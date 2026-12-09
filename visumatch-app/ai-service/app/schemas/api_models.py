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


# Transcribe Schemas
class TranscribeRequest(BaseModel):
    file_path: str = Field(..., description="Relative file path inside STORAGE_ROOT")
    language: Optional[str] = Field(default="id", description="Language code e.g. 'id' or 'en'")


class TranscribeSegment(BaseModel):
    start: float
    end: float
    text: str


class TranscribeResponse(BaseModel):
    duration: float
    language: str
    segments: List[TranscribeSegment]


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


class AudioContextSegment(BaseModel):
    start: float
    end: float
    search_query: str
    keywords: List[str] = Field(default_factory=list)
    mood: str
    reason: str


class AudioContextResponse(BaseModel):
    source: Literal["llm", "fallback"]
    keyword_source: Literal["gemini", "fallback"] = "fallback"
    fallback_reason: Optional[str] = None
    overall_mood: str
    bpm_estimate: int
    segments: List[AudioContextSegment]
