from pydantic_settings import BaseSettings, SettingsConfigDict
from pydantic import Field
from pathlib import Path


class Settings(BaseSettings):
    HOST: str = "0.0.0.0"
    PORT: int = 8001
    INTERNAL_SERVICE_TOKEN: str = Field(default="dev-internal-token")
    STORAGE_ROOT: str = Field(default="/data/storage")
    WHISPER_MODEL: str = "base"
    WHISPER_DEVICE: str = "auto"
    WHISPER_COMPUTE_TYPE: str = "default"
    MAX_CONCURRENT_TRANSCRIBE: int = 2
    MOCK_MODE: bool = False
    # Gemini model used for all LLM calls. Override with LLM_MODEL in .env if
    # Google renames/retires a model (a 404/NOT_FOUND error is logged clearly).
    # gemini-2.5-flash now returns 404 ("no longer available to new users");
    # gemini-3.5-flash-lite is the current replacement recommended by the API.
    LLM_MODEL: str = "gemini-3.5-flash-lite"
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
