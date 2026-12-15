from typing import List, Literal, Optional
from pydantic import BaseModel, Field


# Error Schemas
class ErrorDetail(BaseModel):
    code: str
    message: str


class ErrorResponse(BaseModel):
    error: ErrorDetail


# Health Schema
class HealthResponse(BaseModel):
    status: str = "ok"
    whisper_model_loaded: bool
    mock_mode: bool
    whisper_model: str = "base"
    whisper_device: Optional[str] = None
    whisper_compute_type: Optional[str] = None
    whisper_word_timestamps: Optional[bool] = None
    device_note: Optional[str] = None
    model_error: Optional[str] = None
    # Lightweight Gemini model validation (never contains the API key).
    llm_model: Optional[str] = None
    llm_model_status: Optional[str] = None
    llm_model_message: Optional[str] = None
    llm_model_checked_at: Optional[str] = None


# Transcribe Schemas
class TranscribeRequest(BaseModel):
    file_path: str = Field(..., description="Relative file path inside STORAGE_ROOT")
    language: Optional[str] = Field(default="id", description="Language code e.g. 'id' or 'en'")


class TranscribeWord(BaseModel):
    start: float
    end: float
    word: str
    probability: Optional[float] = None


class TranscribeSegment(BaseModel):
    start: float
    end: float
    text: str
    # Confidence diagnostics (optional so older callers stay compatible).
    avg_logprob: Optional[float] = None
    no_speech_prob: Optional[float] = None
    compression_ratio: Optional[float] = None
    low_confidence: bool = False
    # Per-word timestamps (word_timestamps=True) so lines can be aligned to the
    # first/last spoken word instead of a proportional character split.
    words: List[TranscribeWord] = Field(default_factory=list)


class TranscribeResponse(BaseModel):
    duration: float
    language: str
    language_probability: Optional[float] = None
    segments: List[TranscribeSegment]


# Transcribe job schemas (async progress)
class TranscribeJobStartResponse(BaseModel):
    job_id: str


class TranscribeJobStatus(BaseModel):
    job_id: str
    status: Literal["queued", "running", "cancelling", "done", "failed", "cancelled"]
    stage: str
    progress: int
    eta_seconds: Optional[float] = None
    error: Optional[str] = None
    result: Optional[TranscribeResponse] = None


# Keyword Extraction Schemas
class SegmentInput(BaseModel):
    start: float
    end: float
    text: str


class KeywordExtractRequest(BaseModel):
    language: str = Field(default="id")
    sensitivity_level: int = Field(default=3, ge=1, le=5)
    segments: List[SegmentInput]


class ExtractedKeyword(BaseModel):
    keyword: str = Field(..., max_length=50)
    search_query_en: str
    start: float
    end: float
    segment_index: int


class KeywordExtractResponse(BaseModel):
    source: Literal["llm", "fallback"]
    keywords: List[ExtractedKeyword]


# Keyword Suggest Alternative Schemas
class SuggestAlternativeRequest(BaseModel):
    language: str = Field(default="id")
    segment_text: str
    previous_keyword: str


class SuggestAlternativeResponse(BaseModel):
    keyword: str = Field(..., max_length=50)
    search_query_en: str


# Query Normalize Schemas
class QueryNormalizeRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=100)
    language: Literal["id", "en"] = Field(default="id")


class QueryNormalizeResponse(BaseModel):
    source: Literal["llm", "fallback"]
    search_query_en: str
    tokens: List[str]


# Search Keyword Suggestion Schemas
class KeywordSuggestionRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=100)


class KeywordSuggestionResponse(BaseModel):
    source: Literal["llm"] = "llm"
    keywords: List[str] = Field(default_factory=list)


# Multimodal Audio-Context B-Roll Schemas
class AudioContextRequest(BaseModel):
    song_title: Optional[str] = Field(default=None, max_length=255)
    artist: Optional[str] = Field(default=None, max_length=255)
    genre: Optional[str] = Field(default=None, max_length=100)
    context_hint: Optional[str] = Field(default=None, max_length=500)
    mood_hint: Optional[str] = Field(default=None, max_length=100)
    transcript: Optional[str] = Field(default=None, max_length=20000)
    duration: float = Field(default=30.0, gt=0, le=3600)
    language: str = Field(default="id")
    aspect_ratio: str = Field(default="16:9")
    range_start: float = Field(default=0.0, ge=0, le=3600)
    range_end: Optional[float] = Field(default=None, ge=0, le=3600)
    max_clips: int = Field(default=12, ge=1, le=60)
    min_clip_duration: float = Field(default=3.0, ge=1.0, le=20)
    max_clip_duration: float = Field(default=6.0, ge=2.0, le=30)
    # Provenance of the title so the planner knows how much to trust it. A title
    # guessed from a file name must not override concrete visual evidence.
    title_source: Optional[str] = Field(default=None, max_length=20)
    title_is_confident: Optional[bool] = None
    # Real audio analysis (ffmpeg). Optional: the planner still works without it.
    audio_tempo_bpm: Optional[float] = Field(default=None, ge=0, le=400)
    audio_energy: Optional[float] = Field(default=None, ge=0, le=1)
    # Queries already used by a previous generation of the same window. The new
    # plan must not repeat them so "generate again" varies the result.
    avoid_queries: List[str] = Field(default_factory=list, max_length=64)
    # Reuse an existing global visual theme for this audio window (no new theme
    # is invented). The UI sends this until the audio changes or the user asks
    # for a new theme.
    fixed_visual_theme: Optional[str] = Field(default=None, max_length=100)


class AudioContextSegment(BaseModel):
    start: float
    end: float
    search_query: str
    keywords: List[str] = Field(default_factory=list)
    backup_keywords: List[str] = Field(default_factory=list)
    mood: str
    reason: str


class AudioContextResponse(BaseModel):
    source: Literal["llm", "fallback"]
    keyword_source: Literal["gemini", "fallback"] = "fallback"
    fallback_reason: Optional[str] = None
    # Short, stable category for the fallback: busy | quota | network |
    # model_not_found | invalid_key | slow_response | api_error.
    fallback_category: Optional[str] = None
    overall_mood: str
    visual_theme: Optional[str] = None
    # True when `fixed_visual_theme` was reused instead of a new theme.
    theme_reused: bool = False
    queries_deduplicated: int = 0
    bpm_estimate: int
    segments: List[AudioContextSegment]


# Auto-subtitle refine (Gemini only cleans up Whisper output)
class SubtitleSourceLine(BaseModel):
    start: float
    end: float
    text: str


class SubtitleRefineRequest(BaseModel):
    segments: List[SubtitleSourceLine]
    audio_language: str = Field(default="id")
    subtitle_language: Optional[str] = Field(default=None)
    max_chars: int = Field(default=42, ge=16, le=80)
    max_lines: int = Field(default=2, ge=1, le=3)


class SubtitleLine(BaseModel):
    start: float
    end: float
    text: str
    type: Literal["lyric", "instrument"] = "lyric"


class SubtitleRefineResponse(BaseModel):
    source: Literal["llm", "fallback"]
    translated: bool = False
    fallback_reason: Optional[str] = None
    lines: List[SubtitleLine]
