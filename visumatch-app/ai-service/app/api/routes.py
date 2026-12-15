import logging
import time
from pathlib import Path
from typing import Optional
from fastapi import APIRouter, Depends, Header
from app.core.config import settings
from app.core.errors import (
    FileNotFoundException,
    InvalidLLMKeyException,
    ServiceException
)
from app.core.security import verify_internal_token
from app.schemas.api_models import (
    AudioContextRequest,
    AudioContextResponse,
    ExtractedKeyword,
    KeywordExtractRequest,
    KeywordExtractResponse,
    KeywordSuggestionRequest,
    KeywordSuggestionResponse,
    QueryNormalizeRequest,
    QueryNormalizeResponse,
    SuggestAlternativeRequest,
    SuggestAlternativeResponse,
    SubtitleRefineRequest,
    SubtitleRefineResponse,
    TranscribeJobStartResponse,
    TranscribeJobStatus,
    TranscribeRequest,
    TranscribeResponse
)
from app.services.audio_context import build_fallback_plan
from app.services.llm import GeminiLLMService, llm_error_category, llm_fallback_label
from app.services import llm_health
from app.services.nlp import clean_and_tokenize, extract_fallback_keywords
from app.services.stt import (
    stt_service,
    start_transcription_job,
    get_transcription_job,
    cancel_transcription_job,
)

router = APIRouter(prefix="/v1", dependencies=[Depends(verify_internal_token)])
logger = logging.getLogger("ai_service.api.routes")

# NOTE: `stt_service` is the single shared instance imported from
# app.services.stt (the same object main.py loads the model into at startup).
llm_service = GeminiLLMService()


def _resolve_safe_file_path(relative_path: str) -> Path:
    base = settings.storage_root_path
    resolved = (base / relative_path).resolve()
    # Path traversal protection
    if not str(resolved).startswith(str(base)):
        raise FileNotFoundException("Access denied: Invalid path traversal")
    if not settings.MOCK_MODE and not resolved.is_file():
        raise FileNotFoundException(f"File not found: {relative_path}")
    return resolved


@router.post("/transcribe", response_model=TranscribeResponse)
async def transcribe_endpoint(req: TranscribeRequest):
    file_path = _resolve_safe_file_path(req.file_path)
    # Fail fast with a clear 503 instead of a NoneType error.
    stt_service.ensure_ready()
    return await stt_service.transcribe(file_path, req.language)


@router.post("/llm/check")
async def llm_check_endpoint(
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key"),
):
    """Validate LLM_MODEL with the supplied key via a lightweight models.get.

    Does not spend generate quota and never returns/logs the key. core-api calls
    this with the key it actually uses so the real configuration is validated.
    """
    return llm_health.check_with_key(x_llm_api_key)


@router.post("/transcribe/jobs", response_model=TranscribeJobStartResponse)
async def start_transcribe_job_endpoint(req: TranscribeRequest):
    """Start a transcription job and return immediately with a job id.

    Progress is reported per completed audio chunk and the job can be
    cancelled, so a long song never blocks a single HTTP request.
    """
    file_path = _resolve_safe_file_path(req.file_path)
    # Refuse to create a doomed job when the model is unavailable.
    stt_service.ensure_ready()
    job_id = start_transcription_job(file_path, req.language)
    logger.info("transcribe job started: %s", job_id)
    return TranscribeJobStartResponse(job_id=job_id)


@router.get("/transcribe/jobs/{job_id}", response_model=TranscribeJobStatus)
async def get_transcribe_job_endpoint(job_id: str):
    job = get_transcription_job(job_id)
    if not job:
        raise ServiceException(
            status_code=404,
            code="TRANSCRIBE_JOB_NOT_FOUND",
            message="Transcription job not found",
        )
    return TranscribeJobStatus(**job)


@router.post("/transcribe/jobs/{job_id}/cancel", response_model=TranscribeJobStatus)
async def cancel_transcribe_job_endpoint(job_id: str):
    job = cancel_transcription_job(job_id)
    if not job:
        raise ServiceException(
            status_code=404,
            code="TRANSCRIBE_JOB_NOT_FOUND",
            message="Transcription job not found",
        )
    return TranscribeJobStatus(**job)


@router.post("/subtitle/refine", response_model=SubtitleRefineResponse)
async def refine_subtitles_endpoint(
    req: SubtitleRefineRequest,
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key"),
):
    """Clean up Whisper transcript into subtitle lines using Gemini.

    Gemini may only reformat the provided text (line breaks, punctuation,
    capitalization, optional translation). Any failure — missing key, blocked
    or truncated response, invalid JSON — raises so core-api can fall back to
    the deterministic rule-based splitter. This endpoint never invents lyrics.
    """
    if not x_llm_api_key:
        raise ServiceException(
            status_code=400,
            code="LLM_KEY_NOT_CONFIGURED",
            message="LLM API key is not configured",
        )

    segments = [seg.model_dump() for seg in req.segments]
    try:
        result = await llm_service.refine_subtitles(
            segments=segments,
            audio_language=req.audio_language,
            subtitle_language=req.subtitle_language,
            max_chars=req.max_chars,
            max_lines=req.max_lines,
            api_key=x_llm_api_key,
        )
        return SubtitleRefineResponse(
            source="llm",
            translated=result["translated"],
            fallback_reason=None,
            lines=result["lines"],
        )
    except ServiceException:
        # Preserve the precise reason (quota / network / slow_response /
        # model_not_found / invalid_key) instead of flattening it into a
        # generic 502, so core-api and the UI can explain the fallback.
        raise
    except Exception as exc:
        logger.warning("subtitle refine failed: %s", _short_error_message(exc))
        raise ServiceException(
            status_code=502,
            code="SUBTITLE_REFINE_FAILED",
            message="Subtitle refinement is temporarily unavailable",
            category="api_error",
        )


@router.post("/keywords/extract", response_model=KeywordExtractResponse)
async def extract_keywords_endpoint(
    req: KeywordExtractRequest,
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key")
):
    # If API key is provided, try LLM first
    if x_llm_api_key:
        try:
            keywords = await llm_service.extract_keywords(
                segments=req.segments,
                sensitivity_level=req.sensitivity_level,
                language=req.language,
                api_key=x_llm_api_key
            )
            return KeywordExtractResponse(source="llm", keywords=keywords)
        except InvalidLLMKeyException:
            raise
        except Exception:
            # LLM failed or timed out -> Graceful fallback
            pass

    # Fallback NLP (no key, or LLM failed/timed out)
    fallback_keywords: list[ExtractedKeyword] = []
    for idx, seg in enumerate(req.segments):
        tokens = extract_fallback_keywords(seg.text, limit=req.sensitivity_level, language=req.language)
        for t in tokens:
            fallback_keywords.append(
                ExtractedKeyword(
                    keyword=t,
                    search_query_en=t,
                    start=seg.start,
                    end=seg.end,
                    segment_index=idx
                )
            )
    return KeywordExtractResponse(source="fallback", keywords=fallback_keywords)


@router.post("/keywords/suggest-alternative", response_model=SuggestAlternativeResponse)
async def suggest_alternative_endpoint(
    req: SuggestAlternativeRequest,
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key")
):
    if x_llm_api_key:
        try:
            res = await llm_service.suggest_alternative(
                segment_text=req.segment_text,
                previous_keyword=req.previous_keyword,
                language=req.language,
                api_key=x_llm_api_key
            )
            return SuggestAlternativeResponse(
                keyword=res["keyword"],
                search_query_en=res["search_query_en"]
            )
        except InvalidLLMKeyException:
            raise
        except Exception:
            pass

    # Fallback
    candidates = extract_fallback_keywords(req.segment_text, limit=5, language=req.language)
    alt = next((c for c in candidates if c.lower() != req.previous_keyword.lower()), f"{req.previous_keyword} footage")
    return SuggestAlternativeResponse(
        keyword=alt[:50],
        search_query_en=alt
    )


@router.post("/query/normalize", response_model=QueryNormalizeResponse)
async def normalize_query_endpoint(
    req: QueryNormalizeRequest,
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key")
):
    # LLM attempt within max 2.5s
    if x_llm_api_key:
        try:
            res = await llm_service.normalize_query(
                query=req.query,
                language=req.language,
                api_key=x_llm_api_key,
                timeout_seconds=2.5
            )
            return QueryNormalizeResponse(
                source="llm",
                search_query_en=res["search_query_en"],
                tokens=res["tokens"]
            )
        except InvalidLLMKeyException:
            raise
        except Exception:
            pass

    # Fallback: clean tokens from original query
    tokens = clean_and_tokenize(req.query, req.language)
    search_en = " ".join(tokens) if tokens else req.query
    return QueryNormalizeResponse(
        source="fallback",
        search_query_en=search_en,
        tokens=tokens if tokens else [req.query]
    )


@router.post("/query/suggest-keywords", response_model=KeywordSuggestionResponse)
async def suggest_keywords_endpoint(
    req: KeywordSuggestionRequest,
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key")
):
    """Suggest 4-6 concrete generic English keywords for a stock search.

    Used when a manual/AI keyword returns no relevant clips (e.g. a celebrity
    or copyrighted character). The endpoint never invents clips; it only
    proposes search terms. Failures are handled by core-api as "no suggestion".
    """
    if not x_llm_api_key:
        raise ServiceException(
            status_code=400,
            code="LLM_KEY_NOT_CONFIGURED",
            message="LLM API key is not configured",
        )

    try:
        result = await llm_service.suggest_search_keywords(
            query=req.query,
            api_key=x_llm_api_key,
        )
        return KeywordSuggestionResponse(source="llm", keywords=result["keywords"])
    except InvalidLLMKeyException:
        raise
    except Exception as exc:
        logger.warning("keyword suggestion failed: %s", exc)
        raise ServiceException(
            status_code=502,
            code="SUGGESTION_FAILED",
            message="Keyword suggestion is temporarily unavailable",
        )


def _short_error_message(exc: Exception, limit: int = 200) -> str:
    """Return a single-line, bounded error message safe for logging/response."""
    detail = getattr(exc, "detail", None)
    if isinstance(detail, dict):
        message = detail.get("error", {}).get("message") or detail
    else:
        message = str(exc)
    text = " ".join(str(message).split())
    return text[:limit]


@router.post("/audio/context-segments", response_model=AudioContextResponse)
async def audio_context_segments_endpoint(
    req: AudioContextRequest,
    x_llm_api_key: Optional[str] = Header(default=None, alias="X-LLM-Api-Key")
):
    """Plan cinematic B-roll segments from song metadata, lyrics and mood.

    The endpoint is resilient by design:
    - With an LLM key it asks Gemini for a structured JSON plan.
    - Without a key (or when the LLM fails) it falls back to a deterministic
      mood-based plan so instrumental songs still produce useful clips.

    Every request emits one INFO log line describing whether the key header was
    present (length only, never the value), whether Gemini was actually called,
    its outcome/duration, and whether the rule-based fallback was used and why.
    """
    started = time.perf_counter()
    key_present = bool(x_llm_api_key)
    key_length = len(x_llm_api_key) if x_llm_api_key else 0
    gemini_called = False
    gemini_result = "not_called"
    gemini_error_type: Optional[str] = None
    gemini_error_message: Optional[str] = None
    fallback_reason: Optional[str] = None
    fallback_category: Optional[str] = None

    if key_present:
        gemini_called = True
        try:
            result = await llm_service.analyze_audio_context(
                song_title=req.song_title,
                artist=req.artist,
                genre=req.genre,
                context_hint=req.context_hint,
                transcript=req.transcript,
                duration=req.duration,
                language=req.language,
                aspect_ratio=req.aspect_ratio,
                api_key=x_llm_api_key,
                mood_hint=req.mood_hint,
                range_start=req.range_start,
                range_end=req.range_end,
                max_clips=req.max_clips,
                min_clip_duration=req.min_clip_duration,
                max_clip_duration=req.max_clip_duration,
                title_source=req.title_source,
                title_is_confident=req.title_is_confident,
                audio_tempo_bpm=req.audio_tempo_bpm,
                audio_energy=req.audio_energy,
                avoid_queries=req.avoid_queries,
                fixed_visual_theme=req.fixed_visual_theme,
            )
            duration_ms = (time.perf_counter() - started) * 1000
            logger.info(
                "audio-context request: key_present=%s key_length=%d gemini_called=%s "
                "gemini_result=success duration_ms=%.0f keyword_source=gemini fallback_used=False",
                key_present,
                key_length,
                gemini_called,
                duration_ms,
            )
            return AudioContextResponse(source="llm", keyword_source="gemini", **result)
        except Exception as exc:
            # Any LLM failure (invalid key, wrong model, busy, timeout, bad JSON)
            # is degraded to the rule-based fallback so generation still works.
            gemini_result = "error"
            gemini_error_type = type(exc).__name__
            gemini_error_message = _short_error_message(exc)
            # A short, stable category ("sibuk"/"kuota"/"jaringan"/"model tidak
            # ditemukan") so the UI can explain the fallback clearly.
            label = llm_fallback_label(exc)
            fallback_category = llm_error_category(exc) or "api_error"
            fallback_reason = f"{label}: {gemini_error_message}"
    else:
        fallback_reason = "Header X-LLM-Api-Key tidak ada"

    fallback = build_fallback_plan(
        song_title=req.song_title,
        artist=req.artist,
        genre=req.genre,
        context_hint=req.context_hint,
        transcript=req.transcript,
        duration=req.duration,
        mood_hint=req.mood_hint,
        range_start=req.range_start,
        range_end=req.range_end,
        max_clips=req.max_clips,
        min_clip_duration=req.min_clip_duration,
        max_clip_duration=req.max_clip_duration,
        avoid_queries=req.avoid_queries,
        fixed_visual_theme=req.fixed_visual_theme,
    )
    duration_ms = (time.perf_counter() - started) * 1000
    logger.info(
        "audio-context request: key_present=%s key_length=%d gemini_called=%s "
        "gemini_result=%s gemini_error_type=%s gemini_error=%r duration_ms=%.0f "
        "keyword_source=fallback fallback_used=True fallback_reason=%r",
        key_present,
        key_length,
        gemini_called,
        gemini_result,
        gemini_error_type,
        gemini_error_message,
        duration_ms,
        fallback_reason,
    )
    return AudioContextResponse(
        source="fallback",
        keyword_source="fallback",
        fallback_reason=fallback_reason,
        fallback_category=fallback_category,
        **fallback,
    )
