import asyncio
import json
import logging
import re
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


def _strip_json_codeblock(text: str) -> str:
    text = text.strip()
    if text.startswith("```"):
        text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
        text = re.sub(r"\s*```$", "", text)
    return text.strip()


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
            raise LLMUnavailableException("Gemini API call timed out")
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
            # Check for invalid key errors (401 or specific message)
            if code in (401, 403):
                raise InvalidLLMKeyException(f"Invalid Gemini API Key: {message}")
            if "api_key" in error_msg or "unauthorized" in error_msg or "permission" in error_msg:
                raise InvalidLLMKeyException(f"Invalid Gemini API Key: {message}")
            raise LLMUnavailableException(f"Gemini API error: {message}")
        except Exception as e:
            error_msg = str(e).lower()
            if "not found" in error_msg or "not_found" in error_msg:
                raise LLMModelNotFoundException(model, " ".join(str(e).split())[:200])
            if "api key" in error_msg or "401" in error_msg or "403" in error_msg:
                raise InvalidLLMKeyException("Invalid Gemini API Key")
            raise LLMUnavailableException(f"Unexpected LLM error: {str(e)}")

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
    ) -> dict:
        window_start = max(0.0, float(range_start or 0.0))
        window_end = float(range_end) if range_end is not None else float(duration)
        window_end = max(window_start + 0.5, min(window_end, float(duration)))
        window_length = window_end - window_start

        payload = {
            "song_title": song_title,
            "artist": artist,
            "genre": genre,
            "context_hint": context_hint,
            "mood_hint": mood_hint,
            "transcript": transcript,
            "duration": round(window_length, 2),
            "range_start": round(window_start, 2),
            "range_end": round(window_end, 2),
            "max_clips": max_clips,
            "min_clip_duration": min_clip_duration,
            "max_clip_duration": max_clip_duration,
            "language": language,
            "aspect_ratio": aspect_ratio,
        }

        prompt = f"""
You are a cinematic music-video editor AI that plans stock B-roll for a timeline.

Analyze the audio context below and decide what should appear on screen.

SOURCE PRIORITY (strict):
1. 'song_title' and 'mood_hint' are the STRONGEST signals. If the title references a
   place, activity or theme (for example "Tokyo Drift"), every clip MUST match that theme
   (car racing, drift, street racing, night city, neon roads, speed).
2. 'genre', 'artist' and 'context_hint' reinforce the theme.
3. 'transcript' (lyrics) is only ONE source. Use it only when it explicitly describes
   concrete visuals. If the lyrics are generic, repetitive or do not mention visuals,
   IGNORE them and follow the title + mood.
4. NEVER fall back to generic nature/landscape footage unless the title, mood or lyrics
   explicitly indicate nature.

Audio context JSON:
{json.dumps(payload, ensure_ascii=False)}

Rules:
1. Plan ONLY the requested window: first segment MUST start at {window_start} and the last MUST end at {window_end}.
2. Produce at most {max_clips} consecutive clips. Each clip MUST be between {min_clip_duration} and {max_clip_duration} seconds.
3. No gaps and no overlaps between segments. Do NOT plan outside the window.
4. For each segment return 'keywords': an array of 3-6 CONCRETE English stock-footage
   search terms (objects, places, actions, e.g. ["drift car", "night street", "neon city"]).
   No abstract words, no feelings, no single vague nouns.
5. 'search_query' MUST be in English, 2-6 words, built from the keywords and highly
   searchable on Pexels/Pixabay (e.g. "drift car night street", "tokyo neon street").
6. 'mood' is a short tag of 1-3 words (e.g. "high energy", "neon night", "melancholic").
7. 'reason' is a short explanation of why the clip fits the audio at that timestamp.
8. Output ONLY a valid JSON object, no markdown code blocks, matching this schema:
{{
  "overall_mood": "string",
  "bpm_estimate": 128,
  "segments": [
    {{
      "start": 0.0,
      "end": 4.2,
      "keywords": ["concrete term", "concrete term", "concrete term"],
      "search_query": "english cinematic query",
      "mood": "short mood",
      "reason": "why this clip fits"
    }}
  ]
}}
"""

        logger.debug("final audio-context prompt sent to model:\n%s", prompt)

        raw_response = await self._generate_content_async(api_key, prompt, timeout=45.0)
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

        try:
            bpm = int(round(float(parsed.get("bpm_estimate", 0))))
        except (TypeError, ValueError):
            bpm = 0
        if bpm < 40 or bpm > 220:
            bpm = 100

        overall_mood = str(parsed.get("overall_mood", "")).strip()
        if not overall_mood:
            overall_mood = segments[0]["mood"] or "neutral"

        return {
            "overall_mood": overall_mood,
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

        if not query and keywords:
            query = " ".join(keywords[:3])[:100]

        if not query:
            continue
        prepared.append({
            "start": _clamp(item_start, start, end),
            "end": _clamp(item_end, start, end),
            "search_query": query,
            "keywords": keywords,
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
            "mood": source["mood"] if source else "neutral",
            "reason": source["reason"] if source else "Window plan",
        })
        cursor = stop
        index += 1

    return result