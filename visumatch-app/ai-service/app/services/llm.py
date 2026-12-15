import asyncio
import json
import logging
import re
import time
from abc import ABC, abstractmethod
from typing import List, Optional
from google import genai
from google.genai import errors as genai_errors
from app.core.config import settings
from app.core.errors import (
    InvalidLLMKeyException,
    LLMModelNotFoundException,
    LLMUnavailableException,
)
from app.schemas.api_models import ExtractedKeyword, SegmentInput

logger = logging.getLogger("ai_service.llm")


class BaseLLMService(ABC):
    @abstractmethod
    async def extract_keywords(
        self,
        segments: List[SegmentInput],
        sensitivity_level: int,
        language: str,
        api_key: str
    ) -> List[ExtractedKeyword]:
        pass

    @abstractmethod
    async def suggest_alternative(
        self,
        segment_text: str,
        previous_keyword: str,
        language: str,
        api_key: str
    ) -> dict:
        pass

    @abstractmethod
    async def normalize_query(
        self,
        query: str,
        language: str,
        api_key: str,
        timeout_seconds: float = 2.5
    ) -> dict:
        pass

    @abstractmethod
    async def suggest_search_keywords(
        self,
        query: str,
        api_key: str,
        timeout_seconds: float = 4.0
    ) -> dict:
        pass

    @abstractmethod
    async def analyze_audio_context(
        self,
        song_title: Optional[str],
        artist: Optional[str],
        genre: Optional[str],
        context_hint: Optional[str],
        transcript: Optional[str],
        duration: float,
        language: str,
        aspect_ratio: str,
        api_key: str
    ) -> dict:
        pass

    @abstractmethod
    async def refine_subtitles(
        self,
        segments: List[dict],
        audio_language: str,
        subtitle_language: Optional[str],
        max_chars: int,
        max_lines: int,
        api_key: str,
        timeout_seconds: float = 45.0,
    ) -> dict:
        pass


def _strip_json_codeblock(text: str) -> str:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


def _clip_transcript(transcript: Optional[str], max_chars: int) -> "tuple[Optional[str], bool]":
    """Keep the transcript within `max_chars`, preserving head and tail."""
    text = str(transcript or "").strip()
    if not text:
        return None, False
    limit = max(500, int(max_chars or 0))
    if len(text) <= limit:
        return text, False
    head = int(limit * 0.6)
    tail = limit - head
    return f"{text[:head]} … {text[-tail:]}", True


def _audio_context_timeout(transcript_len: int) -> float:
    """Scale the LLM timeout with transcript size, bounded by config."""
    base = float(settings.LLM_TIMEOUT_SEC)
    per_1k = float(settings.LLM_TIMEOUT_PER_1K_CHARS)
    cap = float(settings.LLM_TIMEOUT_MAX_SEC)
    scaled = base + per_1k * (max(0, transcript_len) / 1000.0)
    return max(base, min(cap, scaled))


# Categories that are worth retrying with a backoff. A missing model or an
# invalid key will never succeed on a second attempt, so they fail fast.
RETRYABLE_LLM_CATEGORIES = frozenset({"busy", "quota", "network", "slow_response"})

# Human-readable, stable reason shown to the user when the LLM is skipped.
LLM_FALLBACK_LABELS = {
    "busy": "sibuk",
    "quota": "kuota",
    "network": "jaringan",
    "model_not_found": "model tidak ditemukan",
    "invalid_key": "API key tidak valid",
    "slow_response": "waktu habis",
}


def llm_error_category(exc: Exception) -> str:
    """Extract the provider category from a ServiceException (detail payload)."""
    category = getattr(exc, "category", None)
    if not category:
        detail = getattr(exc, "detail", None)
        if isinstance(detail, dict):
            category = detail.get("error", {}).get("category")
    return str(category or "").lower()


def is_retryable_llm_error(exc: Exception) -> bool:
    """True when a provider error is transient and worth another attempt."""
    return llm_error_category(exc) in RETRYABLE_LLM_CATEGORIES


def llm_fallback_label(exc: Exception) -> str:
    """A short Indonesian category for the fallback reason shown in the UI."""
    return LLM_FALLBACK_LABELS.get(llm_error_category(exc), "gangguan provider")


class GeminiLLMService(BaseLLMService):
    async def _generate_content_async(self, api_key: str, prompt: str, timeout: Optional[float] = None) -> str:
        model = settings.LLM_MODEL

        def _call_gemini():
            client = genai.Client(api_key=api_key)
            response = client.models.generate_content(
                model=model,
                contents=prompt,
            )
            return response.text

        try:
            if timeout:
                return await asyncio.wait_for(asyncio.to_thread(_call_gemini), timeout=timeout)
            return await asyncio.to_thread(_call_gemini)
        except asyncio.TimeoutError:
            # Our own wait_for fired: the provider was too slow to answer in time.
            logger.warning(
                "LLM request category=slow_response timeout=%.1fs model=%s",
                timeout or 0.0,
                model,
            )
            raise LLMUnavailableException(
                f"Gemini API call timed out after {timeout:.0f}s (category=slow_response)",
                category="slow_response",
            )
        except genai_errors.APIError as e:
            code = getattr(e, "code", None)
            status_text = str(getattr(e, "status", "") or "").upper()
            message = str(getattr(e, "message", "") or str(e))
            error_msg = message.lower()
            # A wrong/retired model name yields 404 NOT_FOUND. Surface a clear,
            # actionable message instead of a generic provider error.
            if (
                code == 404
                or status_text == "NOT_FOUND"
                or "not found" in error_msg
                or "not_found" in error_msg
            ):
                raise LLMModelNotFoundException(model, " ".join(message.split())[:200])
            # Quota / rate limiting is distinct from a slow or network failure.
            if (
                code == 429
                or status_text in ("RESOURCE_EXHAUSTED", "TOO_MANY_REQUESTS")
                or "quota" in error_msg
                or "rate limit" in error_msg
                or "rate_limit" in error_msg
            ):
                logger.warning(
                    "LLM request category=quota code=%s status=%s model=%s",
                    code,
                    status_text,
                    model,
                )
                raise LLMUnavailableException(
                    f"Gemini API quota/rate limit (code={code}): {' '.join(message.split())[:200]}",
                    category="quota",
                )
            # The model can be temporarily overloaded ("high demand"). This is
            # transient, so it is surfaced as `busy` and retried with a backoff.
            if (
                code in (503, 529)
                or status_text in ("UNAVAILABLE", "SERVICE_UNAVAILABLE", "OVERLOADED")
                or "high demand" in error_msg
                or "overloaded" in error_msg
                or "try again later" in error_msg
            ):
                logger.warning(
                    "LLM request category=busy code=%s status=%s model=%s",
                    code,
                    status_text,
                    model,
                )
                raise LLMUnavailableException(
                    f"Gemini sedang sibuk (code={code}): {' '.join(message.split())[:200]}",
                    category="busy",
                )
            # Check for invalid key errors (401 or specific message)
            if code in (401, 403):
                raise InvalidLLMKeyException(f"Invalid Gemini API Key: {message}")
            if "api_key" in error_msg or "unauthorized" in error_msg or "permission" in error_msg:
                raise InvalidLLMKeyException(f"Invalid Gemini API Key: {message}")
            logger.warning(
                "LLM request category=api_error code=%s status=%s model=%s",
                code,
                status_text,
                model,
            )
            raise LLMUnavailableException(f"Gemini API error: {message}", category="api_error")
        except Exception as e:
            error_msg = str(e).lower()
            name = type(e).__name__
            network_hint = name.lower()
            is_network = any(
                key in network_hint
                for key in ("connect", "timeout", "network", "readtimeout", "remoteprotocol")
            ) or any(
                key in error_msg
                for key in (
                    "connection",
                    "network",
                    "temporary failure",
                    "getaddrinfo",
                    "name or service",
                    "connection reset",
                )
            )
            if is_network:
                logger.warning(
                    "LLM request category=network error=%s model=%s", name, model
                )
                raise LLMUnavailableException(
                    f"Gemini network error ({name}): {' '.join(str(e).split())[:200]}",
                    category="network",
                )
            if "not found" in error_msg or "not_found" in error_msg:
                raise LLMModelNotFoundException(model, " ".join(str(e).split())[:200])
            if "api key" in error_msg or "401" in error_msg or "403" in error_msg:
                raise InvalidLLMKeyException("Invalid Gemini API Key")
            logger.warning(
                "LLM request category=unexpected error=%s model=%s", name, model
            )
            raise LLMUnavailableException(f"Unexpected LLM error: {str(e)}", category="api_error")

    async def _generate_content_full(
        self, api_key: str, prompt: str, timeout: Optional[float] = None
    ) -> str:
        """Generate content and reject blocked or truncated responses.

        Unlike ``_generate_content_async``, this inspects the candidate's
        finish reason and prompt feedback. A response that is blocked or cut
        short (e.g. MAX_TOKENS, SAFETY) is treated as a failure so the caller
        can fall back to a deterministic result instead of using partial text.
        """
        model = settings.LLM_MODEL

        def _call_gemini():
            client = genai.Client(api_key=api_key)
            return client.models.generate_content(model=model, contents=prompt)

        try:
            if timeout:
                response = await asyncio.wait_for(
                    asyncio.to_thread(_call_gemini), timeout=timeout
                )
            else:
                response = await asyncio.to_thread(_call_gemini)
        except asyncio.TimeoutError:
            raise LLMUnavailableException(f"Gemini API call timed out after {timeout:.0f}s")
        except genai_errors.APIError as e:
            code = getattr(e, "code", None)
            message = str(getattr(e, "message", "") or str(e))
            error_msg = message.lower()
            if code == 404 or "not found" in error_msg or "not_found" in error_msg:
                raise LLMModelNotFoundException(model, " ".join(message.split())[:200])
            if code in (401, 403):
                raise InvalidLLMKeyException(f"Invalid Gemini API Key: {message}")
            raise LLMUnavailableException(f"Gemini API error: {message}", category="api_error")
        except Exception as e:
            raise LLMUnavailableException(f"Unexpected LLM error: {str(e)}", category="api_error")

        # Blocked prompt?
        feedback = getattr(response, "prompt_feedback", None)
        block_reason = getattr(feedback, "block_reason", None) if feedback else None
        if block_reason:
            raise LLMUnavailableException(f"Gemini blocked the prompt ({block_reason})")

        candidates = getattr(response, "candidates", None) or []
        if not candidates:
            raise LLMUnavailableException("Gemini returned no candidates")

        finish_reason = getattr(candidates[0], "finish_reason", None)
        finish_name = str(finish_reason or "").upper()
        # Accept only a normal stop. Anything else (MAX_TOKENS, SAFETY,
        # RECITATION, ...) means the JSON is incomplete or unreliable.
        normal = (
            finish_name in ("", "NONE", "STOP", "FINISHREASON.STOP", "1")
            and finish_reason is not None
        )
        if finish_reason is None:
            normal = True  # SDK versions that omit finish_reason on success
        if not normal:
            raise LLMUnavailableException(
                f"Gemini response incomplete (finish_reason={finish_name or 'unknown'})"
            )

        try:
            text = getattr(response, "text", None)
        except Exception:
            # ``response.text`` raises when there are no usable parts (e.g.
            # blocked output); treat it as an incomplete response.
            text = None
        if not text or not str(text).strip():
            raise LLMUnavailableException("Gemini returned an empty response")
        return str(text)

    async def _generate_audio_context_with_retry(
        self, api_key: str, prompt: str, timeout: float
    ) -> str:
        """Retry transient provider failures with an escalating backoff.

        A single attempt is bounded by ``timeout``. Transient failures (busy,
        quota, network, slow response) are retried up to
        ``LLM_RETRY_MAX_ATTEMPTS`` times with a 2s -> 6s backoff, and the whole
        sequence never exceeds ``LLM_RETRY_BUDGET_SEC``. Model-not-found and
        invalid-key failures fail fast. The caller always falls back to the
        deterministic plan, so a generate call can never hang here.
        """
        max_retries = max(0, int(settings.LLM_RETRY_MAX_ATTEMPTS))
        base_delay = max(0.0, float(settings.LLM_RETRY_BASE_DELAY_SEC))
        max_delay = max(base_delay, float(settings.LLM_RETRY_MAX_DELAY_SEC))
        budget = max(timeout, float(settings.LLM_RETRY_BUDGET_SEC))
        deadline = time.monotonic() + budget

        attempt = 0
        while True:
            remaining = deadline - time.monotonic()
            attempt_timeout = max(1.0, min(float(timeout), remaining))
            try:
                return await self._generate_content_async(
                    api_key, prompt, timeout=attempt_timeout
                )
            except LLMUnavailableException as exc:
                if attempt >= max_retries or not is_retryable_llm_error(exc):
                    raise
                delay = min(max_delay, base_delay * (2 ** attempt))
                remaining = deadline - time.monotonic()
                if remaining <= 0 or delay >= remaining:
                    # No time left for another attempt within the budget.
                    raise
                logger.warning(
                    "audio-context LLM attempt %d failed (%s); retrying in %.1fs",
                    attempt + 1,
                    llm_fallback_label(exc),
                    delay,
                )
                await asyncio.sleep(delay)
                attempt += 1

    async def refine_subtitles(
        self,
        segments: List[dict],
        audio_language: str,
        subtitle_language: Optional[str],
        max_chars: int,
        max_lines: int,
        api_key: str,
        timeout_seconds: float = 45.0,
    ) -> dict:
        translated = bool(
            subtitle_language
            and audio_language
            and subtitle_language.lower() != audio_language.lower()
        )

        payload = [
            {"start": float(s.get("start", 0)), "end": float(s.get("end", 0)), "text": str(s.get("text", ""))}
            for s in segments
        ]

        if translated:
            language_rule = (
                f"Translate every line into '{subtitle_language}'. Keep the SAME number of "
                "lines, in the SAME order, with the SAME start and end times as the input."
            )
        else:
            language_rule = (
                f"Keep the original language ('{audio_language}'). Do NOT translate."
            )

        prompt = f"""
You are a subtitle formatter. You receive transcript segments produced by a
speech-to-text engine. Your ONLY job is to format them into clean subtitle lines.

ABSOLUTE RULES:
1. Use ONLY the words present in the provided transcript. Do NOT add, invent,
   guess, or recall any lyrics from memory. If a word is not in the transcript,
   it must not appear in your output.
2. You may fix spelling, capitalization and punctuation of the existing words.
3. Split long segments into short subtitle lines of at most {max_chars} characters
   and at most {max_lines} lines per cue.
4. Keep each line's timing within the original segment's start/end.
5. {language_rule}
6. Output ONLY a valid JSON object, no markdown, matching this schema:
{{
  "lines": [
    {{ "start": 0.0, "end": 2.5, "text": "subtitle text", "type": "lyric" }}
  ]
}}

Transcript segments:
{json.dumps(payload, ensure_ascii=False)}
"""

        raw = await self._generate_content_full(api_key, prompt, timeout=timeout_seconds)
        if settings.SUBTITLE_DEBUG:
            logger.info(
                "[subtitle-debug] refine input lines=%d audio_lang=%s sub_lang=%s translated=%s",
                len(payload),
                audio_language,
                subtitle_language or "(same)",
                translated,
            )
            logger.info(
                "[subtitle-debug] refine raw transcript: %s",
                " ".join(str(p.get("text", "")) for p in payload)[:4000],
            )
            logger.info("[subtitle-debug] refine raw response:\n%s", str(raw)[:4000])
        cleaned = _strip_json_codeblock(raw)
        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError:
            raise LLMUnavailableException("Gemini returned invalid JSON for subtitles")

        lines = parsed.get("lines") if isinstance(parsed, dict) else None
        if not isinstance(lines, list) or not lines:
            raise LLMUnavailableException("Gemini returned no subtitle lines")

        normalized: List[dict] = []
        for item in lines:
            if not isinstance(item, dict):
                continue
            try:
                start = float(item.get("start", 0))
                end = float(item.get("end", 0))
            except (TypeError, ValueError):
                continue
            text = str(item.get("text", "")).strip()
            if not text or end <= start:
                continue
            line_type = str(item.get("type", "lyric")).strip().lower()
            normalized.append(
                {
                    "start": round(start, 3),
                    "end": round(end, 3),
                    "text": text,
                    "type": "instrument" if line_type == "instrument" else "lyric",
                }
            )

        if not normalized:
            raise LLMUnavailableException("Gemini returned no usable subtitle lines")

        return {"translated": translated, "lines": normalized}

    async def extract_keywords(
        self,
        segments: List[SegmentInput],
        sensitivity_level: int,
        language: str,
        api_key: str
    ) -> List[ExtractedKeyword]:
        segments_data = [
            {"index": i, "start": s.start, "end": s.end, "text": s.text}
            for i, s in enumerate(segments)
        ]

        prompt = f"""
You are an expert video editor AI that extracts visual keywords for stock video B-roll matching.
Given the following transcript segments in '{language}', extract exactly up to {sensitivity_level} visual keywords per segment.
Rules:
1. Every keyword must be highly visual, tangible, and representative of what stock footage should appear on screen (e.g., 'pantai', 'sunset', 'orang berlari').
2. Do not use abstract stop-words or vague expressions.
3. Each keyword MUST be at most 50 characters.
4. Provide a corresponding 'search_query_en' which is the natural English translation/search phrase for stock video platforms (Pexels, Shutterstock).
5. Output ONLY a valid JSON array of objects, with no markdown code blocks, matching this schema:
[
  {{
    "segment_index": 0,
    "keyword": "string (max 50 chars)",
    "search_query_en": "string",
    "start": 0.0,
    "end": 4.2
  }}
]

Transcript segments:
{json.dumps(segments_data, ensure_ascii=False)}
"""

        raw_response = await self._generate_content_async(api_key, prompt, timeout=15.0)
        cleaned = _strip_json_codeblock(raw_response)
        
        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError:
            # 1 retry attempt
            retry_prompt = f"Fix this invalid JSON and return ONLY valid JSON array:\n{cleaned}"
            raw_response2 = await self._generate_content_async(api_key, retry_prompt, timeout=10.0)
            cleaned2 = _strip_json_codeblock(raw_response2)
            parsed = json.loads(cleaned2)

        results: List[ExtractedKeyword] = []
        for item in parsed:
            kw = str(item.get("keyword", "")).strip()[:50]
            sq = str(item.get("search_query_en", "")).strip() or kw
            idx = int(item.get("segment_index", 0))
            if 0 <= idx < len(segments):
                seg = segments[idx]
                results.append(
                    ExtractedKeyword(
                        keyword=kw,
                        search_query_en=sq,
                        start=float(item.get("start", seg.start)),
                        end=float(item.get("end", seg.end)),
                        segment_index=idx
                    )
                )
        return results

    async def suggest_alternative(
        self,
        segment_text: str,
        previous_keyword: str,
        language: str,
        api_key: str
    ) -> dict:
        prompt = f"""
You are a stock footage matching assistant.
Segment Context ({language}): "{segment_text}"
Previous Keyword to avoid: "{previous_keyword}"

Provide a fresh, distinct, visually relevant alternative keyword for stock video search.
Rules:
1. Must NOT be "{previous_keyword}".
2. Keyword must be max 50 characters.
3. Provide an English stock footage search query 'search_query_en'.
4. Return ONLY a valid JSON object:
{{
  "keyword": "alternative keyword",
  "search_query_en": "english search phrase"
}}
"""
        raw = await self._generate_content_async(api_key, prompt, timeout=5.0)
        cleaned = _strip_json_codeblock(raw)
        data = json.loads(cleaned)
        return {
            "keyword": str(data.get("keyword", "")).strip()[:50],
            "search_query_en": str(data.get("search_query_en", "")).strip()
        }

    async def normalize_query(
        self,
        query: str,
        language: str,
        api_key: str,
        timeout_seconds: float = 2.5
    ) -> dict:
        prompt = f"""
Given the search query "{query}" in '{language}':
1. If the query is a person's name, celebrity, or a copyrighted film/TV character,
   keep that name in 'search_query_en' unchanged. Do NOT replace it with a genre,
   theme, or unrelated visual subject.
2. Otherwise extract the main visual subject/action tokens (discard stop words).
3. Translate/expand into a concise English stock video search query 'search_query_en'.
Output ONLY valid JSON:
{{
  "search_query_en": "english search phrase",
  "tokens": ["token1", "token2"]
}}
"""
        raw = await self._generate_content_async(api_key, prompt, timeout=timeout_seconds)
        cleaned = _strip_json_codeblock(raw)
        data = json.loads(cleaned)
        return {
            "search_query_en": str(data.get("search_query_en", "")).strip(),
            "tokens": [str(t).strip() for t in data.get("tokens", []) if str(t).strip()]
        }

    async def suggest_search_keywords(
        self,
        query: str,
        api_key: str,
        timeout_seconds: float = 4.0
    ) -> dict:
        prompt = f"""
You suggest generic English keywords for a free stock-video search.
The user's search query is: "{query}"

Rules:
1. If the query names a real person, celebrity, or a copyrighted film/TV character, do NOT try to find that person or character. Instead suggest 4-6 concrete, generic English stock-footage search terms describing the closest visual theme (actions, objects, places, styles).
2. If the query is already a normal visual search, suggest 4-6 related concrete English keywords that are likely to exist in free stock libraries.
3. Every keyword must be lowercase, 1-4 words, concrete and searchable. No abstract feelings, no explanations, no film titles, no invented clips.
4. Return ONLY a valid JSON object with no markdown code blocks:
{{"keywords": ["keyword one", "keyword two", "keyword three", "keyword four"]}}
"""
        raw = await self._generate_content_async(api_key, prompt, timeout=timeout_seconds)
        cleaned = _strip_json_codeblock(raw)

        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError:
            retry_prompt = f"Fix this invalid JSON and return ONLY valid JSON object with a keywords array:\n{cleaned}"
            raw_retry = await self._generate_content_async(api_key, retry_prompt, timeout=timeout_seconds)
            parsed = json.loads(_strip_json_codeblock(raw_retry))

        raw_keywords = parsed.get("keywords", []) if isinstance(parsed, dict) else []
        if not isinstance(raw_keywords, list):
            raw_keywords = []

        query_key = re.sub(r"[^a-z0-9\s-]", "", str(query or "").lower()).strip()
        keywords: List[str] = []
        seen = set()
        for item in raw_keywords:
            keyword = re.sub(r"[^a-zA-Z0-9\s-]", " ", str(item or "")).strip().lower()
            keyword = re.sub(r"\s+", " ", keyword)[:40].strip()
            if not keyword or keyword == query_key or keyword in seen:
                continue
            seen.add(keyword)
            keywords.append(keyword)
            if len(keywords) >= 6:
                break

        return {"keywords": keywords}

    async def analyze_audio_context(
        self,
        song_title: Optional[str],
        artist: Optional[str],
        genre: Optional[str],
        context_hint: Optional[str],
        transcript: Optional[str],
        duration: float,
        language: str,
        aspect_ratio: str,
        api_key: str,
        mood_hint: Optional[str] = None,
        range_start: float = 0.0,
        range_end: Optional[float] = None,
        max_clips: int = 12,
        min_clip_duration: float = 3.0,
        max_clip_duration: float = 6.0,
        title_source: Optional[str] = None,
        title_is_confident: Optional[bool] = None,
        audio_tempo_bpm: Optional[float] = None,
        audio_energy: Optional[float] = None,
        avoid_queries: Optional[List[str]] = None,
        fixed_visual_theme: Optional[str] = None,
    ) -> dict:
        window_start = max(0.0, float(range_start or 0.0))
        window_end = float(range_end) if range_end is not None else float(duration)
        window_end = max(window_start + 0.5, min(window_end, float(duration)))
        window_length = window_end - window_start

        clipped_transcript, transcript_truncated = _clip_transcript(
            transcript, settings.LLM_MAX_TRANSCRIPT_CHARS
        )

        title_trust = "unknown"
        if title_is_confident is True:
            title_trust = "confident"
        elif title_is_confident is False:
            title_trust = "uncertain"

        avoid_list = [str(q).strip() for q in (avoid_queries or []) if str(q).strip()][:40]

        fixed_theme = " ".join(str(fixed_visual_theme or "").split())[:100] or None

        payload = {
            "song_title": song_title,
            "title_source": title_source,
            "title_trust": title_trust,
            "artist": artist,
            "genre": genre,
            "context_hint": context_hint,
            "mood_hint": mood_hint,
            "transcript": clipped_transcript,
            "transcript_truncated": transcript_truncated,
            "audio_tempo_bpm": audio_tempo_bpm,
            "audio_energy": audio_energy,
            "fixed_visual_theme": fixed_theme,
            "duration": round(window_length, 2),
            "range_start": round(window_start, 2),
            "range_end": round(window_end, 2),
            "max_clips": max_clips,
            "min_clip_duration": min_clip_duration,
            "max_clip_duration": max_clip_duration,
            "avoid_queries": avoid_list,
            "language": language,
            "aspect_ratio": aspect_ratio,
        }

        if fixed_theme:
            theme_rule = f"""
THEME IS FIXED for this window: "{fixed_theme}".
- Keep every keyword and search_query inside this exact theme.
- 'visual_theme' in your output MUST be exactly "{fixed_theme}".
- Do NOT invent a different global theme.
"""
        else:
            theme_rule = (
                "STEP 1 — Pick ONE global visual theme for the whole window, as described above."
            )

        prompt = f"""
You are a senior music-video editor planning stock B-roll for a timeline.

STEP 1 — Pick ONE global visual theme for the whole window.
- 'visual_theme' MUST be a short, concrete phrase a stock-video search could use
  (place + subject + style), for example "rainy neon city at night".
- Base it on song_title, mood_hint, genre and CONCRETE imagery in the transcript.
- 'title_trust' tells you how much to trust the title:
  * "confident": the title is real metadata, use it as the strongest signal.
  * "uncertain": the title was guessed from a file name; treat it as a weak hint.
  * "unknown": there is no title at all.
  When the title is not confident, build the theme from concrete visuals in the
  transcript plus the mood, and keep it general. Never invent a specific person,
  brand, film, game or place that the inputs do not support.

{theme_rule}

STEP 2 — For each planned segment return:
- 'keywords': 3-6 CONCRETE visual keywords. Each one MUST name something a camera
  can film: a person, a place, an object, nature, an activity or the weather.
  FORBIDDEN (never use these as keywords): abstract nouns and feelings such as
  love, sadness, memory, time, jealousy, freedom, hope, soul, destiny,
  relationship, nostalgia, dream.
- 'search_query': 2-6 English words built as SUBJECT + ACTION/ATMOSPHERE + STYLE
  (time of day, colour, camera angle), for example "woman opening door golden hour".
  NEVER output a single word: a lone noun matches unrelated clips.
- 'backup_keywords': 2-4 more concrete keywords from the SAME global theme, used
  when the main query finds no clip. They must stay inside the theme.
- 'mood' (1-3 words) and 'reason' (short, no lyrics quoted).

STEP 3 — Uniqueness is MANDATORY:
- No two segments may share the same 'search_query'.
- No 'search_query' may equal any string in 'avoid_queries'.
- If two segments would be similar, vary the subject, the camera angle or the time
  of day (for example "cyclist crossing bridge at dawn" vs "cyclist close up rain").
  If you run out of distinct ideas, keep the same subject but change the action,
  angle or time of day. Never output a single-word query.

PACING: 'audio_tempo_bpm' and 'audio_energy' are measured from the real audio.
High tempo/energy -> dynamic actions and motion. Low tempo/energy -> calmer, slower
scenes. Use them to choose subjects and actions, never as keyword text.

SOURCE PRIORITY (strict):
1. A confident 'song_title' and 'mood_hint' are the strongest signals.
2. 'genre', 'artist' and 'context_hint' reinforce the theme.
3. 'transcript' (lyrics) is only ONE source. Use it only when it explicitly
   describes concrete visuals. If the lyrics are generic or non-visual, IGNORE them
   and follow the title + mood + theme.
4. NEVER fall back to generic nature/landscape footage unless the title, mood or
   lyrics explicitly indicate nature.

Audio context JSON:
{json.dumps(payload, ensure_ascii=False)}

Rules:
1. Plan ONLY the requested window: first segment MUST start at {window_start} and the last MUST end at {window_end}.
2. Produce at most {max_clips} consecutive clips. Each clip MUST be between {min_clip_duration} and {max_clip_duration} seconds.
3. No gaps and no overlaps between segments. Do NOT plan outside the window.
4. Output ONLY a valid JSON object, no markdown code blocks, matching this schema:
{{
  "overall_mood": "string",
  "visual_theme": "concrete phrase",
  "bpm_estimate": 128,
  "segments": [
    {{
      "start": 0.0,
      "end": 4.2,
      "keywords": ["concrete term", "concrete term", "concrete term"],
      "backup_keywords": ["concrete term", "concrete term"],
      "search_query": "subject action style",
      "mood": "short mood",
      "reason": "why this clip fits"
    }}
  ]
}}
"""

        # Never log the prompt body: it contains the transcript (lyrics).
        logger.debug(
            "audio-context prompt prepared: segments<=%d transcript_chars=%d truncated=%s",
            max_clips,
            len(clipped_transcript or ""),
            transcript_truncated,
        )

        # Scale the timeout with the (clipped) transcript size and retry once on
        # a timeout instead of immediately falling back to heuristic keywords.
        request_timeout = _audio_context_timeout(len(clipped_transcript or ""))
        logger.info(
            "audio-context LLM: model=%s transcript_chars=%d prompt_chars=%d truncated=%s timeout=%.1fs",
            settings.LLM_MODEL,
            len(clipped_transcript or ""),
            len(prompt),
            transcript_truncated,
            request_timeout,
        )
        raw_response = await self._generate_audio_context_with_retry(
            api_key, prompt, request_timeout
        )
        logger.debug("raw audio-context model response:\n%s", raw_response)
        cleaned = _strip_json_codeblock(raw_response)

        try:
            parsed = json.loads(cleaned)
        except json.JSONDecodeError:
            retry_prompt = f"Fix this invalid JSON and return ONLY a valid JSON object:\n{cleaned}"
            raw_response2 = await self._generate_content_async(api_key, retry_prompt, timeout=20.0)
            logger.debug("raw audio-context model response (retry):\n%s", raw_response2)
            parsed = json.loads(_strip_json_codeblock(raw_response2))

        segments = _normalize_audio_segments(
            parsed.get("segments", []),
            duration,
            window_start=window_start,
            window_end=window_end,
            max_clips=max_clips,
            min_clip_duration=min_clip_duration,
            max_clip_duration=max_clip_duration,
        )
        if not segments:
            raise LLMUnavailableException("LLM returned an empty B-roll plan")

        deduplicated = ensure_unique_queries(segments, avoid_list)

        try:
            bpm = int(round(float(parsed.get("bpm_estimate", 0))))
        except (TypeError, ValueError):
            bpm = 0
        if bpm < 40 or bpm > 220:
            bpm = 100

        overall_mood = str(parsed.get("overall_mood", "")).strip()
        if not overall_mood:
            overall_mood = segments[0]["mood"] or "neutral"

        visual_theme = " ".join(str(parsed.get("visual_theme", "") or "").split())[:100]
        theme_reused = False
        if fixed_theme:
            # A fixed theme always wins so repeated generates on the same audio
            # window stay on the same visual theme.
            visual_theme = fixed_theme
            theme_reused = True

        return {
            "overall_mood": overall_mood,
            "visual_theme": visual_theme or None,
            "theme_reused": theme_reused,
            "queries_deduplicated": deduplicated,
            "bpm_estimate": bpm,
            "segments": segments,
        }


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _normalize_audio_segments(
    raw_segments: list,
    duration: float,
    window_start: float = 0.0,
    window_end: Optional[float] = None,
    max_clips: int = 12,
    min_clip_duration: float = 3.0,
    max_clip_duration: float = 6.0,
) -> list:
    """Normalize LLM output into a bounded, gapless plan inside the window."""
    safe_duration = float(duration) if duration and float(duration) > 0 else 30.0
    start = max(0.0, min(float(window_start or 0.0), safe_duration))
    end = float(window_end) if window_end is not None else safe_duration
    end = max(start + 0.5, min(end, safe_duration))

    prepared = []
    for item in raw_segments or []:
        try:
            item_start = float(item.get("start", 0))
            item_end = float(item.get("end", 0))
        except (TypeError, ValueError):
            continue
        query = str(item.get("search_query", "")).strip()
        mood = str(item.get("mood", "")).strip()
        reason = str(item.get("reason", "")).strip()

        raw_keywords = item.get("keywords", [])
        keywords: List[str] = []
        if isinstance(raw_keywords, list):
            for keyword in raw_keywords:
                cleaned_keyword = str(keyword).strip()[:80]
                if cleaned_keyword:
                    keywords.append(cleaned_keyword)
            keywords = keywords[:6]

        raw_backup = item.get("backup_keywords", [])
        backup_keywords: List[str] = []
        if isinstance(raw_backup, list):
            for keyword in raw_backup:
                cleaned_keyword = str(keyword).strip()[:80]
                if cleaned_keyword and cleaned_keyword not in keywords:
                    backup_keywords.append(cleaned_keyword)
            backup_keywords = backup_keywords[:6]

        if not query and keywords:
            query = " ".join(keywords[:3])[:100]

        if not query:
            continue
        prepared.append({
            "start": _clamp(item_start, start, end),
            "end": _clamp(item_end, start, end),
            "search_query": query,
            "keywords": keywords,
            "backup_keywords": backup_keywords,
            "mood": mood,
            "reason": reason,
        })

    prepared.sort(key=lambda s: s["start"])

    def source_at(cursor: float):
        for item in prepared:
            if item["start"] <= cursor < item["end"]:
                return item
        preceding = [item for item in prepared if item["start"] <= cursor]
        if preceding:
            return preceding[-1]
        return prepared[0] if prepared else None

    limit = max(1, int(max_clips))
    low = max(0.5, float(min_clip_duration))
    high = max(low, float(max_clip_duration))
    desired = min(max((end - start) / limit, low), high)

    result = []
    cursor = start
    index = 0
    while cursor < end - 0.05 and len(result) < limit:
        stop = min(cursor + desired, end)
        if end - stop < 1.0:
            stop = end
        if stop - cursor < 0.5:
            break
        source = source_at(cursor)
        result.append({
            "start": round(cursor, 2),
            "end": round(stop, 2),
            "search_query": source["search_query"] if source else "cinematic b roll",
            "keywords": source["keywords"] if source else [],
            "backup_keywords": source["backup_keywords"] if source else [],
            "mood": source["mood"] if source else "neutral",
            "reason": source["reason"] if source else "Window plan",
        })
        cursor = stop
        index += 1

    return result


# Concrete camera/style qualifiers used only to keep queries distinct. They are
# searchable visual terms, never abstract feelings.
QUERY_STYLE_QUALIFIERS = [
    "close up",
    "wide shot",
    "aerial view",
    "low angle",
    "golden hour",
    "blue hour",
    "night rain",
    "slow motion",
    "backlit",
    "candid",
]


def _query_key(value: str) -> str:
    return " ".join(str(value or "").lower().split())


def ensure_unique_queries(segments: list, avoid_queries: Optional[List[str]] = None) -> int:
    """Guarantee that no two segments share a search query.

    Also avoids every query in ``avoid_queries`` (previous generation of the same
    window). Variants are always at least two words and prefer the segment's own
    keyword pairs before appending a concrete camera/style qualifier, so a
    replacement stays on theme instead of collapsing to a single broad word.

    Returns the number of queries that had to be changed.
    """
    used = {_query_key(q) for q in (avoid_queries or []) if _query_key(q)}
    changed = 0

    for segment in segments or []:
        query = str(segment.get("search_query", "") or "").strip()
        key = _query_key(query)
        if key and key not in used:
            used.add(key)
            continue

        keywords = [
            str(k).strip()
            for k in (segment.get("backup_keywords") or [])
            + (segment.get("keywords") or [])
            if str(k).strip()
        ]

        candidates: List[str] = []
        # 1. Pairs of the segment's own SHORT concrete keywords. Long entries are
        #    already full queries (heuristic fallback), so pairing them would
        #    concatenate two sentences.
        short_keywords = [k for k in keywords if 1 <= len(k.split()) <= 3]
        for index, first in enumerate(short_keywords):
            for second in short_keywords[index + 1 :]:
                if first != second:
                    candidates.append(f"{first} {second}")
        # 2. The original query + a concrete camera/style qualifier.
        for qualifier in QUERY_STYLE_QUALIFIERS:
            candidates.append(f"{query} {qualifier}")
        # 3. One keyword + a qualifier.
        for keyword in keywords:
            for qualifier in QUERY_STYLE_QUALIFIERS:
                candidates.append(f"{keyword} {qualifier}")

        replacement = ""
        for candidate in candidates:
            text = " ".join(candidate.split())[:100]
            if len(text.split()) < 2:
                continue
            candidate_key = _query_key(text)
            if text and candidate_key not in used:
                replacement = text
                break

        if not replacement:
            qualifier = QUERY_STYLE_QUALIFIERS[0]
            replacement = " ".join(f"{query} {qualifier}".split())[:100]

        segment["search_query"] = replacement
        used.add(_query_key(replacement))
        changed += 1

    return changed