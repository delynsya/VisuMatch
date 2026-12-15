from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field
from pathlib import Path


class Settings(BaseSettings):
    HOST: str = "0.0.0.0"
    PORT: int = 8001
    INTERNAL_SERVICE_TOKEN: str = Field(default="dev-internal-token")
    STORAGE_ROOT: str = Field(default="/data/storage")
    WHISPER_MODEL: str = "medium"
    WHISPER_DEVICE: str = "auto"
    WHISPER_COMPUTE_TYPE: str = "int8"
    MAX_CONCURRENT_TRANSCRIBE: int = 1
    MOCK_MODE: bool = False
    # Voice-activity-detection (VAD). "auto" keeps VAD but re-runs without it
    # when it drops most of the track (Silero VAD can misclassify singing in the
    # second half of a song as non-speech, truncating the transcript).
    WHISPER_VAD_FILTER: str = "auto"  # auto | true | false
    WHISPER_VAD_THRESHOLD: float = 0.5
    WHISPER_VAD_MIN_SILENCE_MS: int = 2000
    WHISPER_VAD_SPEECH_PAD_MS: int = 400
    # In "auto" mode, if the VAD transcript ends before this fraction of the
    # audio (and audio still has energy after it), re-transcribe without VAD.
    WHISPER_VAD_COVERAGE_GUARD: float = 0.6
    # Pre-decide VAD vs no-VAD from a cheap Silero analysis so a useless VAD pass
    # is never run twice. When detected speech is below this fraction of the
    # track, VAD is misclassifying singing/music and is skipped up front.
    WHISPER_VAD_MIN_SPEECH_RATIO: float = 0.15
    # If the first VAD-detected speech starts after this fraction of the track,
    # VAD likely dropped the intro vocals (kept only the tail). Skip VAD so the
    # whole song is transcribed instead of "subtitles only near the end".
    WHISPER_VAD_MAX_INTRO_RATIO: float = 0.3
    # Segments whose confidence is below these are kept but flagged for review.
    WHISPER_LOW_CONF_LOGPROB: float = -0.8
    WHISPER_LOW_CONF_NO_SPEECH: float = 0.6
    # Tail recovery: when the KEPT transcript ends well before the audio ends and
    # that gap still has speech (cheap VAD) and audio energy, re-transcribe only
    # the gap with a stronger, more permissive decode. Recovers dense/quiet
    # vocals that the main pass drops (high no_speech_prob). Never transcribes a
    # purely instrumental tail (VAD ratio 0 -> skipped).
    WHISPER_TAIL_RETRY: bool = True
    WHISPER_TAIL_RETRY_MIN_GAP_SEC: float = 8.0
    WHISPER_TAIL_RETRY_PAD_SEC: float = 1.0
    # Opt-in: re-transcribe low-confidence segments with beam 8 + temperature
    # fallback. Off by default because its accuracy gain is unverified without a
    # reference; it roughly adds 50% processing time.
    WHISPER_RETRY_LOW_CONF: bool = False
    # Verbose subtitle diagnostics (detected language, raw vs refined text,
    # per-segment confidence). Never logs secrets/API keys.
    SUBTITLE_DEBUG: bool = False
    # Gemini model used for all LLM calls. Override with LLM_MODEL in .env if
    # Google renames/retires a model (a 404/NOT_FOUND error is logged clearly).
    # gemini-2.5-flash now returns 404 ("no longer available to new users");
    # gemini-3.5-flash-lite is the current replacement recommended by the API.
    LLM_MODEL: str = "gemini-3.5-flash-lite"
    # Optional key used ONLY for the lightweight startup model check. The normal
    # flow passes the key per request (X-LLM-Api-Key); leave empty to skip the
    # startup check. Never logged.
    LLM_API_KEY: str = ""
    # Lightweight `models.get` validation of LLM_MODEL (no generate quota).
    LLM_MODEL_CHECK_ON_STARTUP: bool = True
    LLM_MODEL_CHECK_TIMEOUT_SEC: float = 5.0
    # Base timeout for a single audio-context request. It scales up with the
    # transcript size (seconds added per 1000 transcript characters) and is
    # capped by LLM_TIMEOUT_MAX_SEC. One retry is attempted on timeout.
    LLM_TIMEOUT_SEC: float = 45.0
    LLM_TIMEOUT_PER_1K_CHARS: float = 6.0
    LLM_TIMEOUT_MAX_SEC: float = 150.0
    # Resilience for transient provider failures ("high demand"/503/429/network).
    # A failed attempt is retried with an escalating delay (2s, then up to 6s),
    # but the whole sequence stays under LLM_RETRY_BUDGET_SEC so a generate call
    # can never hang. Model-not-found / invalid-key are never retried.
    LLM_RETRY_MAX_ATTEMPTS: int = 2
    LLM_RETRY_BASE_DELAY_SEC: float = 2.0
    LLM_RETRY_MAX_DELAY_SEC: float = 6.0
    LLM_RETRY_BUDGET_SEC: float = 20.0
    # Cap the transcript embedded in the prompt so a very long song cannot blow
    # up the request. Head+tail is kept when over the cap.
    LLM_MAX_TRANSCRIPT_CHARS: int = 6000
    # Enable verbose audio-context B-Roll diagnostics (title/mood/prompt/query).
    BROLL_DEBUG: bool = False

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore"
    )

    @property
    def storage_root_path(self) -> Path:
        return Path(self.STORAGE_ROOT).resolve()


settings = Settings()
