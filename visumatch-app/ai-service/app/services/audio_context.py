"""Heuristic fallback for the Multimodal Audio-Context B-Roll Matcher.

Used when no LLM API key is configured or when the Gemini call fails.
The fallback still understands song titles / context hints such as
"Tokyo Drift - High Energy" and maps them to cinematic stock queries.
"""

import logging
from typing import Dict, List, Optional

from app.services.llm import ensure_unique_queries

logger = logging.getLogger("ai_service.audio_context")

MOOD_RULES = [
    (
        "high energy",
        [
            "night city neon lights",
            "car drifting smoke",
            "jdm car racing",
            "tokyo street night",
            "speedometer close up",
            "crowd concert lights",
        ],
        {"drift", "racing", "race", "tokyo", "neon", "energy", "energetic", "fast", "edm", "rock", "hype", "adrenaline", "speed"},
        128,
    ),
    (
        "calm",
        [
            "calm ocean waves sunset",
            "misty forest aerial",
            "slow clouds time lapse",
            "coffee morning light",
            "quiet lake reflection",
        ],
        {"calm", "chill", "lofi", "lo-fi", "ambient", "slow", "relax", "relaxing", "peaceful", "soft", "acoustic", "sunset"},
        72,
    ),
    (
        "melancholic",
        [
            "rain on window city",
            "lonely street night",
            "silhouette sunset",
            "empty room shadows",
            "foggy road headlights",
        ],
        {"sad", "melancholic", "melancholy", "rain", "lonely", "nostalgia", "nostalgic", "emotional", "slow", "blue"},
        76,
    ),
    (
        "epic",
        [
            "mountain aerial cinematic",
            "storm clouds time lapse",
            "desert dunes sunset",
            "ocean cliffs drone",
            "dramatic sky sunrise",
        ],
        {"epic", "cinematic", "orchestral", "trailer", "dramatic", "heroic", "battle", "powerful"},
        92,
    ),
    (
        "dark",
        [
            "dark alley neon rain",
            "smoke low light portrait",
            "underground tunnel lights",
            "night skyline storm",
            "black and white street",
        ],
        {"dark", "horror", "mystery", "mysterious", "gritty", "industrial", "techno", "underground"},
        110,
    ),
]

# Neutral fallback only. Deliberately avoids nature/landscape so an unknown
# title never silently turns into beaches, mountains or forests. Every query
# still names a concrete filmable subject (the matcher rejects generic-only
# queries).
DEFAULT_QUERIES = [
    "hands typing laptop close up",
    "coffee cup table morning",
    "person walking crosswalk",
    "bicycle wheel motion",
    "window curtain daylight",
]

# Explicit visual themes that win over generic mood when the title clearly
# references them (e.g. "Tokyo Drift" -> racing, "Ocean Waves" -> nature).
THEME_RULES = [
    (
        "racing",
        {
            "drift", "drifting", "racing", "race", "racer", "car", "cars", "jdm",
            "tokyo", "speed", "speeding", "motor", "motorcycle", "motorsport",
            "highway", "drive", "streetracing", "nightdrive", "turbo", "engine",
        },
        [
            "car drifting smoke",
            "jdm car racing",
            "night city car street",
            "tokyo street night",
            "speedometer close up",
        ],
    ),
    (
        "nature",
        {
            "nature", "forest", "mountain", "ocean", "sea", "beach", "river",
            "waterfall", "jungle", "wildlife", "landscape", "desert", "snow",
            "lake", "sunset", "sunrise", "sky", "valley", "island", "rainforest",
        },
        [
            "aerial forest landscape",
            "ocean waves beach",
            "mountain peak drone",
            "river waterfall nature",
            "sunset sky landscape",
        ],
    ),
    (
        "city",
        {
            "city", "urban", "street", "downtown", "skyline", "neon", "night",
            "traffic", "subway", "rooftop", "skyscraper",
        },
        [
            "city street night",
            "neon city skyline",
            "urban street lifestyle",
            "downtown traffic",
            "city lights bokeh",
        ],
    ),
]


def _combined_text(
    song_title: Optional[str],
    artist: Optional[str],
    genre: Optional[str],
    context_hint: Optional[str],
    transcript: Optional[str],
) -> str:
    parts = [song_title, artist, genre, context_hint, transcript]
    return " ".join([p for p in parts if p]).lower()


def detect_mood(text: str, mood_hint: Optional[str] = None) -> Dict:
    if mood_hint:
        hint = mood_hint.strip().lower()
        for mood, queries, keywords, bpm in MOOD_RULES:
            if hint == mood:
                return {"mood": mood, "queries": queries, "bpm": bpm}

    tokens = set(text.replace("-", " ").replace("/", " ").split())
    for mood, queries, keywords, bpm in MOOD_RULES:
        if tokens & keywords or any(k in text for k in keywords if len(k) > 3):
            return {"mood": mood, "queries": queries, "bpm": bpm}
    return {"mood": "neutral", "queries": DEFAULT_QUERIES, "bpm": 100}


def detect_theme(text: str) -> Optional[Dict]:
    if not text:
        return None

    lower = text.lower()
    tokens = set(lower.replace("-", " ").replace("/", " ").split())
    for theme, keywords, queries in THEME_RULES:
        if tokens & keywords or any(k in lower for k in keywords if " " in k):
            return {"theme": theme, "queries": queries}
    return None


def window_bounds(
    duration: float,
    range_start: float = 0.0,
    range_end: Optional[float] = None,
) -> tuple:
    safe_duration = float(duration) if duration and float(duration) > 0 else 30.0
    start = max(0.0, min(float(range_start or 0.0), safe_duration))
    end = float(range_end) if range_end is not None else safe_duration
    end = max(start + 0.5, min(end, safe_duration))
    return start, end


def build_window_plan(
    queries: List[str],
    mood: str,
    reason: str,
    window_start: float,
    window_end: float,
    max_clips: int = 12,
    min_len: float = 3.0,
    max_len: float = 6.0,
) -> List[Dict]:
    """Build a bounded, gapless B-roll plan inside a selected time window."""
    start = max(0.0, float(window_start))
    end = max(start + 0.5, float(window_end))
    limit = max(1, int(max_clips))
    low = max(0.5, float(min_len))
    high = max(low, float(max_len))
    # Spread the window across the allowed clip count so the default 60s / 12
    # clips fills the window exactly, while respecting the min/max clip length.
    desired = min(max((end - start) / limit, low), high)

    segments: List[Dict] = []
    cursor = start
    index = 0
    while cursor < end - 0.05 and len(segments) < limit:
        stop = min(cursor + desired, end)
        if end - stop < 1.0:
            stop = end
        if stop - cursor < 0.5:
            break
        segments.append(
            {
                "start": round(cursor, 2),
                "end": round(stop, 2),
                "search_query": queries[index % len(queries)] if queries else "cinematic b roll",
                "keywords": list(queries[:6]),
                "backup_keywords": [
                    query for query in queries if query != queries[index % len(queries)]
                ][:4],
                "mood": mood,
                "reason": reason,
            }
        )
        cursor = stop
        index += 1

    return segments


def build_fallback_plan(
    song_title: Optional[str],
    artist: Optional[str],
    genre: Optional[str],
    context_hint: Optional[str],
    transcript: Optional[str],
    duration: float,
    mood_hint: Optional[str] = None,
    range_start: float = 0.0,
    range_end: Optional[float] = None,
    max_clips: int = 12,
    min_clip_duration: float = 3.0,
    max_clip_duration: float = 6.0,
    avoid_queries: Optional[List[str]] = None,
    fixed_visual_theme: Optional[str] = None,
) -> Dict:
    text = _combined_text(song_title, artist, genre, context_hint, transcript)
    title_text = " ".join(
        [p for p in [song_title, artist, genre, context_hint] if p]
    ).lower()

    fixed_theme = " ".join(str(fixed_visual_theme or "").split())[:100] or None

    profile = detect_mood(text, mood_hint)
    theme = detect_theme(title_text) or detect_theme(text)

    # Title theme first, then mood, then neutral defaults (never nature by accident).
    if fixed_theme:
        # A reused theme must survive a Gemini fallback, so it leads the queries.
        queries: List[str] = [fixed_theme] + list(DEFAULT_QUERIES)
    elif theme:
        queries = list(theme["queries"])
    elif profile["mood"] != "neutral":
        queries = list(profile["queries"])
    else:
        queries = list(DEFAULT_QUERIES)

    logger.debug(
        "heuristic plan input: song_title=%r genre=%r context_hint=%r mood_hint=%r "
        "transcript_len=%s -> mood=%r theme=%r queries=%r",
        song_title,
        genre,
        context_hint,
        mood_hint,
        len(transcript or ""),
        profile["mood"],
        theme["theme"] if theme else None,
        queries,
    )

    safe_duration = float(duration) if duration and float(duration) > 0 else 30.0
    start, end = window_bounds(safe_duration, range_start, range_end)

    reason = (
        f"Fallback theme match from song title ({theme['theme']})"
        if theme
        else "Fallback mood match from song title, genre, and context hint"
    )

    segments = build_window_plan(
        queries,
        profile["mood"],
        reason,
        start,
        end,
        max_clips=max_clips,
        min_len=min_clip_duration,
        max_len=max_clip_duration,
    )

    # The heuristic plan cycles a short list, so the same query can repeat inside
    # one generation. Guarantee uniqueness (and avoid a previous generation's
    # queries) without leaving the theme.
    deduplicated = ensure_unique_queries(segments, avoid_queries)

    visual_theme = fixed_theme or (
        f"{theme['theme']} scene" if theme else (queries[0] if queries else None)
    )

    logger.debug(
        "heuristic window plan: window=%.2f-%.2f max_clips=%s clip_len=%.1f-%.1f -> %s segments "
        "deduplicated=%s",
        start,
        end,
        max_clips,
        min_clip_duration,
        max_clip_duration,
        len(segments),
        deduplicated,
    )

    return {
        "overall_mood": profile["mood"],
        "visual_theme": visual_theme,
        "theme_reused": bool(fixed_theme),
        "queries_deduplicated": deduplicated,
        "bpm_estimate": profile["bpm"],
        "segments": segments,
    }
