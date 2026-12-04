import asyncio
import os
import re
import subprocess
import tempfile
from abc import ABC, abstractmethod
from pathlib import Path
from typing import List, Optional

from app.core.config import settings
from app.core.errors import STTFailedException, UnsupportedMediaException
from app.schemas.api_models import TranscribeResponse, TranscribeSegment

HALLUCINATION_EXACT = {
    "",
    "...",
    "â€¦",
    "â™ª",
    "musik",
    "music",
    "[musik]",
    "[music]",
    "(musik)",
    "(music)",
    "thank you",
    "thanks",
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "like and subscribe",
    "subscribe",
    "terima kasih",
    "sampai jumpa",
}

HALLUCINATION_PATTERNS = (
    re.compile(r"^(terima kasih|thanks?)\b.*(menonton|mendengarkan|watch)", re.IGNORECASE),
    re.compile(r"^(jangan lupa )?(like|subscribe|subrek|subcribe)", re.IGNORECASE),
    re.compile(r"^sampai jumpa", re.IGNORECASE),
    re.compile(r"^selamat datang di (channel|video)", re.IGNORECASE),
    re.compile(r"^(this is|it's) (a |an )?(music|song)", re.IGNORECASE),
    re.compile(r"^(instrumental|musik|music) (only|instrumental)", re.IGNORECASE),
)


def _normalize_text(value: str) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()


def _word_tokens(text: str) -> List[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def _looks_like_hallucination(text: str) -> bool:
    normalized = _normalize_text(text)
    lowered = normalized.lower()
    if lowered in HALLUCINATION_EXACT:
        return True
    if not re.search(r"[a-zA-Z0-9]", normalized):
        return True
    if any(pattern.search(normalized) for pattern in HALLUCINATION_PATTERNS):
        return True

    words = _word_tokens(normalized)
    if len(words) >= 3 and len(set(words)) == 1:
        return True
    if len(words) >= 4 and (len(set(words)) / len(words)) < 0.35:
        return True
    return False


def _segment_is_speech(
    segment,
    text: str,
    previous_text: str,
) -> bool:
    if not text or _looks_like_hallucination(text):
        return False
    if previous_text and text.lower() == previous_text.lower():
        return False

    no_speech = float(getattr(segment, "no_speech_prob", 0.0) or 0.0)
    avg_logprob = float(getattr(segment, "avg_logprob", 0.0) or 0.0)
    compression = float(getattr(segment, "compression_ratio", 1.0) or 1.0)

    if no_speech >= 0.6 and avg_logprob < -0.6:
        return False
    if avg_logprob < -1.5:
        return False
    if compression >= 2.4:
        return False
    return True


class BaseSTTService(ABC):
    @abstractmethod
    def load_model(self) -> None:
        pass

    @abstractmethod
    def is_loaded(self) -> bool:
        pass

    @abstractmethod
    async def transcribe(self, audio_path: Path, language: Optional[str] = "id") -> TranscribeResponse:
        pass


class FasterWhisperSTTService(BaseSTTService):
    def __init__(self):
        self._model = None
        self._semaphore = asyncio.Semaphore(settings.MAX_CONCURRENT_TRANSCRIBE)

    def load_model(self) -> None:
        if settings.MOCK_MODE:
            return
        from faster_whisper import WhisperModel
        # Auto selects device (cuda/cpu)
        self._model = WhisperModel(
            settings.WHISPER_MODEL,
            device=settings.WHISPER_DEVICE,
            compute_type=settings.WHISPER_COMPUTE_TYPE
        )

    def is_loaded(self) -> bool:
        if settings.MOCK_MODE:
            return True
        return self._model is not None

    def _extract_audio_with_ffmpeg(self, input_file: Path) -> Path:
        temp_wav = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        temp_wav.close()
        temp_path = Path(temp_wav.name)

        cmd = [
            "ffmpeg",
            "-y",
            "-i", str(input_file),
            "-vn",
            "-acodec", "pcm_s16le",
            "-ar", "16000",
            "-ac", "1",
            str(temp_path)
        ]

        try:
            res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            if res.returncode != 0:
                raise UnsupportedMediaException(
                    f"FFmpeg audio extraction failed: {res.stderr.decode('utf-8', errors='ignore')[:200]}"
                )
            return temp_path
        except FileNotFoundError:
            raise STTFailedException("FFmpeg executable not found on system")

    def _transcribe_blocking(self, wav_path: Path, language: Optional[str]) -> TranscribeResponse:
        try:
            segments_gen, info = self._model.transcribe(
                str(wav_path),
                language=language if language else None,
                beam_size=5,
                vad_filter=True,
                condition_on_previous_text=False,
                no_speech_threshold=0.6,
                log_prob_threshold=-1.0,
                compression_ratio_threshold=2.4,
            )
            segments: List[TranscribeSegment] = []
            previous_text = ""
            for segment in segments_gen:
                clean_text = _normalize_text(segment.text)
                if not _segment_is_speech(segment, clean_text, previous_text):
                    continue
                start = round(max(0.0, float(segment.start)), 2)
                end = round(max(start, float(segment.end)), 2)
                if end - start <= 0:
                    continue
                segments.append(
                    TranscribeSegment(start=start, end=end, text=clean_text)
                )
                previous_text = clean_text

            duration = round(max(0.0, float(info.duration or 0.0)), 2)

            return TranscribeResponse(
                duration=duration,
                language=info.language or (language or "id"),
                segments=segments,
            )
        except Exception as e:
            raise STTFailedException(f"Transcribe execution error: {str(e)}")

    async def transcribe(self, file_path: Path, language: Optional[str] = "id") -> TranscribeResponse:
        if settings.MOCK_MODE:
            return TranscribeResponse(
                duration=12.5,
                language=language or "id",
                segments=[
                    TranscribeSegment(start=0.0, end=4.2, text="Mock transcription segment one."),
                    TranscribeSegment(start=4.5, end=8.0, text="Mock transcription segment two."),
                    TranscribeSegment(start=8.2, end=12.5, text="Mock transcription segment three.")
                ],
            )

        async with self._semaphore:
            # 1. Extract audio via ffmpeg
            wav_path = await asyncio.to_thread(self._extract_audio_with_ffmpeg, file_path)
            try:
                # 2. Run faster-whisper in threadpool
                return await asyncio.to_thread(self._transcribe_blocking, wav_path, language)
            finally:
                if wav_path.exists():
                    try:
                        os.unlink(wav_path)
                    except OSError:
                        pass
