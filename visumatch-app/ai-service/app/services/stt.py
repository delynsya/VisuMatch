import asyncio
import logging
import os
import re
import subprocess
import tempfile
import threading
import time
import uuid
import array
import math
import wave
from abc import ABC, abstractmethod
from pathlib import Path
from typing import Callable, Dict, List, Optional

from app.core.config import settings
from app.core.errors import (
    ModelNotLoadedException,
    STTFailedException,
    UnsupportedMediaException,
)
from app.schemas.api_models import TranscribeResponse, TranscribeSegment

logger = logging.getLogger("ai_service.stt")


class _TranscribeCancelled(Exception):
    """Raised internally when a transcription job is cancelled."""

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
    segment: Dict,
    text: str,
    previous_text: str,
) -> bool:
    if not text or _looks_like_hallucination(text):
        return False
    if previous_text and text.lower() == previous_text.lower():
        return False

    no_speech = float(segment.get("no_speech_prob") or 0.0)
    avg_logprob = float(segment.get("avg_logprob") or 0.0)
    compression = float(segment.get("compression_ratio") or 1.0)

    # High-confidence non-speech / hallucination markers.
    if no_speech >= 0.9 and avg_logprob < -0.5:
        return False
    if no_speech >= 0.6 and avg_logprob < -0.6:
        return False
    if avg_logprob < -1.5:
        return False
    if compression >= 2.4:
        return False
    return True


def _segment_low_confidence(segment: Dict) -> bool:
    """Kept but uncertain segment: still shown, flagged so the user reviews it."""
    no_speech = float(segment.get("no_speech_prob") or 0.0)
    avg_logprob = float(segment.get("avg_logprob") or 0.0)
    compression = float(segment.get("compression_ratio") or 1.0)
    return (
        avg_logprob < settings.WHISPER_LOW_CONF_LOGPROB
        or no_speech >= settings.WHISPER_LOW_CONF_NO_SPEECH
        or compression >= 2.4
    )


def _tail_has_audio(
    wav_path: Path,
    after_s: float,
    min_span: float = 8.0,
    rms_threshold: float = 200.0,
) -> bool:
    """True when the audio after `after_s` still contains meaningful energy.

    Used to detect a VAD that dropped most of a song: if real audio remains but
    VAD produced no segments there, we re-transcribe without VAD.
    """
    try:
        with wave.open(str(wav_path), "rb") as w:
            sr = w.getframerate() or 16000
            n = w.getnframes()
            start = int(max(0.0, after_s) * sr)
            if n <= start:
                return False
            if (n - start) / float(sr) < min_span:
                return False
            w.setpos(start)
            frames = w.readframes(n - start)
        samples = array.array("h")
        samples.frombytes(frames)
        if not samples:
            return False
        rms = math.sqrt(sum(float(x) * float(x) for x in samples) / len(samples))
        return rms >= rms_threshold
    except Exception:  # noqa: BLE001
        return False


def _wav_duration(wav_path: Path) -> float:
    try:
        with wave.open(str(wav_path), "rb") as w:
            sr = w.getframerate() or 16000
            return float(w.getnframes()) / float(sr)
    except Exception:  # noqa: BLE001
        return 0.0


def _head_has_audio(
    wav_path: Path,
    before_s: float,
    min_span: float = 8.0,
    rms_threshold: float = 200.0,
) -> bool:
    """True when the audio BEFORE `before_s` still contains meaningful energy."""
    try:
        with wave.open(str(wav_path), "rb") as w:
            sr = w.getframerate() or 16000
            end = int(max(0.0, before_s) * sr)
            if end / float(sr) < min_span:
                return False
            w.setpos(0)
            frames = w.readframes(end)
        samples = array.array("h")
        samples.frombytes(frames)
        if not samples:
            return False
        rms = math.sqrt(sum(float(x) * float(x) for x in samples) / len(samples))
        return rms >= rms_threshold
    except Exception:  # noqa: BLE001
        return False


def _vad_coverage(wav_path: Path, duration: float) -> Optional[Dict]:
    """Cheap Silero VAD pass (no transcription) to decide VAD usefulness.

    Returns region count, total speech seconds, first/last speech time and the
    speech ratio, or None when the analysis is unavailable. This lets us skip a
    VAD pass up front when Silero misclassifies singing/music, instead of
    transcribing with VAD and then re-transcribing without it.
    """
    try:
        import numpy as np  # noqa: F401 - bundled with faster-whisper
        from faster_whisper.vad import get_speech_timestamps, VadOptions

        with wave.open(str(wav_path), "rb") as w:
            sr = w.getframerate() or 16000
            raw = w.readframes(w.getnframes())
        audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        options = VadOptions(
            threshold=settings.WHISPER_VAD_THRESHOLD,
            min_silence_duration_ms=settings.WHISPER_VAD_MIN_SILENCE_MS,
            speech_pad_ms=settings.WHISPER_VAD_SPEECH_PAD_MS,
        )
        regions = get_speech_timestamps(audio, options)
        if not regions:
            return {"regions": 0, "speech_total": 0.0, "first_start": 0.0, "last_end": 0.0, "ratio": 0.0}
        total = sum(float(r["end"] - r["start"]) for r in regions) / float(sr)
        first = float(regions[0]["start"]) / float(sr)
        last = float(regions[-1]["end"]) / float(sr)
        return {
            "regions": len(regions),
            "speech_total": round(total, 2),
            "first_start": round(first, 2),
            "last_end": round(last, 2),
            "ratio": round(total / max(0.001, duration), 3),
        }
    except Exception:  # noqa: BLE001
        return None


def _should_skip_vad(coverage: Optional[Dict], duration: float) -> bool:
    """True when a VAD pass would likely drop vocals (so skip it up front)."""
    if coverage is None:
        return False
    if coverage.get("regions", 0) == 0:
        return True
    if coverage.get("ratio", 0.0) < settings.WHISPER_VAD_MIN_SPEECH_RATIO:
        return True
    if duration > 0 and coverage.get("last_end", 0.0) < duration * settings.WHISPER_VAD_COVERAGE_GUARD:
        return True
    # Tail-only VAD: the first detected speech starts very late, so the intro
    # vocals would be dropped ("subtitles appear only near the end").
    if duration > 0 and coverage.get("first_start", 0.0) > duration * settings.WHISPER_VAD_MAX_INTRO_RATIO:
        return True
    return False


def _vad_coverage_slice(wav_path: Path, start_s: float, end_s: float) -> Optional[Dict]:
    """Silero VAD coverage for a sub-range of a wav (temp file). Cheap, no STT."""
    if end_s - start_s <= 0:
        return None
    tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
    tmp.close()
    path = Path(tmp.name)
    try:
        with wave.open(str(wav_path), "rb") as w:
            sr = w.getframerate() or 16000
            params = w.getparams()
            w.setpos(int(max(0.0, start_s) * sr))
            frames = w.readframes(int(max(0.0, end_s - start_s) * sr))
        with wave.open(str(path), "wb") as out:
            out.setparams(params)
            out.writeframes(frames)
        return _vad_coverage(path, max(0.0, end_s - start_s))
    except Exception:  # noqa: BLE001
        return None
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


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
        self._model_error: Optional[str] = None
        self._device_effective: str = settings.WHISPER_DEVICE or "auto"
        self._device_note: Optional[str] = None

    def _build_model(self, device: str):
        from faster_whisper import WhisperModel

        return WhisperModel(
            settings.WHISPER_MODEL,
            device=device,
            compute_type=settings.WHISPER_COMPUTE_TYPE,
        )

    def load_model(self) -> None:
        """Load the Whisper model, honestly tracking success/failure.

        If the requested device is `auto`/`cuda` and CUDA is unavailable (e.g.
        missing cuBLAS DLLs), automatically fall back to CPU with a clear log and
        device note instead of leaving the model unloaded or hanging.
        """
        if settings.MOCK_MODE:
            self._model = None
            self._model_error = None
            self._device_note = "MOCK_MODE aktif; model Whisper tidak dimuat (data tiruan)."
            logger.info("STT: MOCK_MODE aktif, model Whisper tidak dimuat.")
            return

        requested = (settings.WHISPER_DEVICE or "auto").strip().lower() or "auto"
        try:
            self._model = self._build_model(settings.WHISPER_DEVICE)
            self._device_effective = requested
            self._model_error = None
            self._device_note = None
            logger.info(
                "STT: model '%s' dimuat (device=%s compute_type=%s)",
                settings.WHISPER_MODEL,
                requested,
                settings.WHISPER_COMPUTE_TYPE,
            )
            return
        except Exception as exc:  # noqa: BLE001
            first_error = f"{type(exc).__name__}: {exc}"
            logger.warning(
                "STT: gagal memuat model pada device=%s: %s", requested, first_error
            )
            if requested in ("auto", "cuda"):
                try:
                    self._model = self._build_model("cpu")
                    self._device_effective = "cpu"
                    self._model_error = None
                    self._device_note = (
                        f"Fallback ke CPU karena device '{requested}' gagal dimuat "
                        f"({first_error[:160]})."
                    )
                    logger.info(
                        "STT: berhasil fallback ke CPU (device efektif=cpu)."
                    )
                    return
                except Exception as exc2:  # noqa: BLE001
                    self._model_error = (
                        f"{first_error}; fallback CPU juga gagal: "
                        f"{type(exc2).__name__}: {exc2}"
                    )
            else:
                self._model_error = first_error

            self._model = None
            self._device_effective = requested
            logger.error("STT: model Whisper GAGAL dimuat: %s", self._model_error)

    def is_loaded(self) -> bool:
        # Honest: True only when the model object actually exists.
        return self._model is not None

    def ensure_ready(self) -> None:
        """Raise a clear 503 when the model is required but not available."""
        if settings.MOCK_MODE:
            return
        if self._model is None:
            raise ModelNotLoadedException(self._model_error)

    def health_info(self) -> Dict:
        return {
            "whisper_model_loaded": self.is_loaded(),
            "mock_mode": settings.MOCK_MODE,
            "whisper_model": settings.WHISPER_MODEL,
            "whisper_device": self._device_effective,
            "whisper_compute_type": settings.WHISPER_COMPUTE_TYPE,
            "whisper_word_timestamps": True,
            "device_note": self._device_note,
            "model_error": self._model_error,
        }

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

    def _resolve_vad(self):
        """Return (use_vad, auto). `auto` keeps VAD but guards coverage."""
        mode = (settings.WHISPER_VAD_FILTER or "auto").strip().lower()
        if mode in ("0", "false", "off", "no", "none"):
            return False, False
        if mode in ("1", "true", "on", "yes"):
            return True, False
        return True, True  # "auto" (default)

    @staticmethod
    def _vad_params() -> Dict:
        return {
            "threshold": settings.WHISPER_VAD_THRESHOLD,
            "min_silence_duration_ms": settings.WHISPER_VAD_MIN_SILENCE_MS,
            "speech_pad_ms": settings.WHISPER_VAD_SPEECH_PAD_MS,
        }

    def _collect_segments(
        self,
        wav_path: Path,
        language: Optional[str],
        use_vad: bool,
        vad_params: Optional[Dict],
        on_progress: Optional[Callable[[float], None]],
        cancel_event: Optional[threading.Event],
    ):
        kwargs = {
            "language": language if language else None,
            "beam_size": 5,
            "condition_on_previous_text": False,
            "no_speech_threshold": 0.6,
            "log_prob_threshold": -1.0,
            "compression_ratio_threshold": 2.4,
            "word_timestamps": True,
        }
        if use_vad:
            kwargs["vad_filter"] = True
            if vad_params:
                kwargs["vad_parameters"] = vad_params
        else:
            kwargs["vad_filter"] = False

        segments_gen, info = self._model.transcribe(str(wav_path), **kwargs)
        total = float(getattr(info, "duration", 0.0) or 0.0)
        raw: List[Dict] = []
        for segment in segments_gen:
            if cancel_event is not None and cancel_event.is_set():
                raise _TranscribeCancelled()
            raw.append(
                {
                    "start": round(max(0.0, float(segment.start)), 2),
                    "end": round(max(0.0, float(segment.end)), 2),
                    "text": _normalize_text(segment.text),
                    "avg_logprob": float(getattr(segment, "avg_logprob", 0.0) or 0.0),
                    "no_speech_prob": float(getattr(segment, "no_speech_prob", 0.0) or 0.0),
                    "compression_ratio": float(getattr(segment, "compression_ratio", 1.0) or 1.0),
                    "words": [
                        {
                            "start": round(max(0.0, float(w.start)), 2),
                            "end": round(max(0.0, float(w.end)), 2),
                            "word": _normalize_text(getattr(w, "word", "")),
                            "probability": round(float(getattr(w, "probability", 0.0) or 0.0), 4),
                        }
                        for w in (getattr(segment, "words", None) or [])
                    ],
                }
            )
            if on_progress is not None and total > 0:
                on_progress(min(1.0, float(segment.end) / total))
        return raw, info

    def _recover_tail(
        self,
        wav_path: Path,
        language: Optional[str],
        from_s: float,
        duration: float,
        existing: List[TranscribeSegment],
    ) -> List[TranscribeSegment]:
        """Re-transcribe [from_s - pad, duration] with a permissive decode.

        Returns only new, non-hallucination lyric segments that do not overlap
        the existing transcript. Recovered segments are flagged low_confidence so
        the UI marks them for review (they are the densest, hardest part).
        """
        pad = float(settings.WHISPER_TAIL_RETRY_PAD_SEC or 1.0)
        start = max(0.0, from_s - pad)
        if duration - start <= 0.5:
            return []

        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.close()
        path = Path(tmp.name)
        try:
            with wave.open(str(wav_path), "rb") as w:
                sr = w.getframerate() or 16000
                params = w.getparams()
                w.setpos(int(start * sr))
                frames = w.readframes(int((duration - start) * sr))
            with wave.open(str(path), "wb") as out:
                out.setparams(params)
                out.writeframes(frames)

            segs_gen, _info = self._model.transcribe(
                str(path),
                language=language if language else None,
                beam_size=8,
                temperature=[0.0, 0.2, 0.4],
                condition_on_previous_text=False,
                no_speech_threshold=0.9,
                log_prob_threshold=-1.5,
                compression_ratio_threshold=2.8,
                word_timestamps=True,
                vad_filter=False,
            )
            recovered: List[TranscribeSegment] = []
            for seg in segs_gen:
                text = _normalize_text(getattr(seg, "text", ""))
                if not text or _looks_like_hallucination(text):
                    continue
                compression = float(getattr(seg, "compression_ratio", 1.0) or 1.0)
                if compression >= 2.6:
                    continue
                gstart = round(max(from_s - 0.5, start + float(seg.start)), 2)
                gend = round(min(duration, start + float(seg.end)), 2)
                if gend - gstart < 0.4:
                    continue
                # Never duplicate/overlap what the main pass already kept.
                if any(gstart < s.end and gend > s.start for s in existing):
                    continue
                if any(gstart < r.end and gend > r.start for r in recovered):
                    continue
                recovered.append(
                    TranscribeSegment(
                        start=gstart,
                        end=gend,
                        text=text,
                        avg_logprob=round(float(getattr(seg, "avg_logprob", 0.0) or 0.0), 4),
                        no_speech_prob=round(float(getattr(seg, "no_speech_prob", 0.0) or 0.0), 4),
                        compression_ratio=round(compression, 3),
                        low_confidence=True,
                        words=[
                            {
                                "start": round(max(0.0, start + float(w.start)), 2),
                                "end": round(max(0.0, start + float(w.end)), 2),
                                "word": _normalize_text(getattr(w, "word", "")),
                                "probability": round(float(getattr(w, "probability", 0.0) or 0.0), 4),
                            }
                            for w in (getattr(seg, "words", None) or [])
                        ],
                    )
                )
            return recovered
        except Exception as exc:  # noqa: BLE001
            logger.warning("STT: tail recovery failed: %s", exc)
            return []
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass

    def _transcribe_blocking(
        self,
        wav_path: Path,
        language: Optional[str],
        on_progress: Optional[Callable[[float], None]] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> TranscribeResponse:
        try:
            use_vad, auto = self._resolve_vad()
            vad_params = self._vad_params() if use_vad else None
            audio_duration = _wav_duration(wav_path)

            # Pre-decide VAD vs no-VAD from a cheap Silero analysis so a useless
            # VAD pass is never run before re-transcribing without it. This also
            # catches VAD that keeps only the tail of a song (which would drop the
            # intro vocals), not just VAD that ends early.
            vad_coverage: Optional[Dict] = None
            if auto and use_vad:
                vad_analysis_started = time.perf_counter()
                vad_coverage = _vad_coverage(wav_path, audio_duration)
                vad_analysis_s = time.perf_counter() - vad_analysis_started
                if _should_skip_vad(vad_coverage, audio_duration):
                    logger.info(
                        "STT: Silero VAD miskin (regions=%s ratio=%s end=%ss/%.0fs); lewati VAD sejak awal (analisis %.2fs).",
                        (vad_coverage or {}).get("regions"),
                        (vad_coverage or {}).get("ratio"),
                        (vad_coverage or {}).get("last_end"),
                        audio_duration,
                        vad_analysis_s,
                    )
                    use_vad = False
                    vad_params = None

            # Keep progress monotonic even if we re-transcribe without VAD.
            last_frac = {"value": 0.0}

            def report(frac: float) -> None:
                if on_progress is None:
                    return
                value = max(last_frac["value"], min(1.0, max(0.0, frac)))
                last_frac["value"] = value
                on_progress(value)

            transcribe_started = time.perf_counter()
            raw, info = self._collect_segments(
                wav_path, language, use_vad, vad_params, report, cancel_event
            )
            duration = round(max(0.0, float(getattr(info, "duration", 0.0) or 0.0)), 2)
            logger.info(
                "STT: pass 1 (%s) %.1fs, segs=%d; vad_coverage=%s",
                "vad" if use_vad else "no-vad",
                time.perf_counter() - transcribe_started,
                len(raw),
                vad_coverage,
            )

            # Safety net (rare now): if a VAD pass still truncated coverage at
            # either end while audio energy remains there, re-run once without VAD.
            if auto and use_vad and duration > 0:
                last_end = max((seg["end"] for seg in raw), default=0.0)
                first_start = min((seg["start"] for seg in raw), default=0.0)
                ends_early = (
                    last_end < duration * settings.WHISPER_VAD_COVERAGE_GUARD
                    and _tail_has_audio(wav_path, last_end)
                )
                starts_late = (
                    first_start > duration * settings.WHISPER_VAD_MAX_INTRO_RATIO
                    and _head_has_audio(wav_path, first_start)
                )
                if ends_early or starts_late:
                    logger.info(
                        "STT: VAD coverage buruk (start=%.1fs end=%.1fs / %.1fs); ulangi tanpa VAD.",
                        first_start,
                        last_end,
                        duration,
                    )
                    raw, info = self._collect_segments(
                        wav_path, language, False, None, report, cancel_event
                    )
                    duration = round(
                        max(0.0, float(getattr(info, "duration", 0.0) or 0.0)), 2
                    )

            segments: List[TranscribeSegment] = []
            previous_text = ""
            for seg in raw:
                text = _normalize_text(seg["text"])
                if not _segment_is_speech(seg, text, previous_text):
                    continue
                start = round(max(0.0, float(seg["start"])), 2)
                end = round(max(start, float(seg["end"])), 2)
                if end - start <= 0:
                    continue
                segments.append(
                    TranscribeSegment(
                        start=start,
                        end=end,
                        text=text,
                        avg_logprob=round(seg["avg_logprob"], 4),
                        no_speech_prob=round(seg["no_speech_prob"], 4),
                        compression_ratio=round(seg["compression_ratio"], 3),
                        low_confidence=_segment_low_confidence(seg),
                        words=[
                            {
                                "start": w["start"],
                                "end": w["end"],
                                "word": w["word"],
                                "probability": w["probability"],
                            }
                            for w in seg.get("words", [])
                        ],
                    )
                )
                previous_text = text

            # Tail recovery: the KEPT transcript can end well before the audio
            # ends when the main pass drops dense/quiet vocals (high no_speech).
            # Re-transcribe only that gap with a stronger, permissive decode, but
            # only when the gap still has speech (cheap VAD) and audio energy, so
            # a purely instrumental outro is never turned into lyrics.
            if settings.WHISPER_TAIL_RETRY and duration > 0 and segments:
                kept_last = max(s.end for s in segments)
                gap = duration - kept_last
                min_gap = float(settings.WHISPER_TAIL_RETRY_MIN_GAP_SEC or 8.0)
                if gap >= min_gap and _tail_has_audio(wav_path, kept_last, min_span=min_gap):
                    gap_vad = _vad_coverage_slice(wav_path, kept_last, duration)
                    if gap_vad and gap_vad.get("ratio", 0.0) > 0.0:
                        recovered = self._recover_tail(
                            wav_path,
                            language,
                            kept_last,
                            duration,
                            existing=segments,
                        )
                        if recovered:
                            segments.extend(recovered)
                            segments.sort(key=lambda s: s.start)
                            logger.info(
                                "STT: tail recovery added %d segment(s) in gap %.1f-%.1fs (vad_ratio=%.3f).",
                                len(recovered),
                                kept_last,
                                duration,
                                gap_vad.get("ratio", 0.0),
                            )

            if on_progress is not None:
                report(1.0)

            if settings.SUBTITLE_DEBUG:
                logger.info(
                    "[subtitle-debug] whisper: model=%s requested=%s detected=%s p=%.4f vad=%s segs=%d cover=%.1f-%.1f",
                    settings.WHISPER_MODEL,
                    language or "auto",
                    getattr(info, "language", None),
                    float(getattr(info, "language_probability", 0.0) or 0.0),
                    "on" if use_vad else "off",
                    len(segments),
                    segments[0].start if segments else 0.0,
                    segments[-1].end if segments else 0.0,
                )
                for s in segments:
                    logger.info(
                        "[subtitle-debug] seg %.2f-%.2f logp=%.3f nsp=%.3f cr=%.2f low=%s | %s",
                        s.start,
                        s.end,
                        s.avg_logprob or 0.0,
                        s.no_speech_prob or 0.0,
                        s.compression_ratio or 0.0,
                        s.low_confidence,
                        s.text,
                    )

            return TranscribeResponse(
                duration=duration,
                language=info.language or (language or "id"),
                language_probability=round(
                    float(getattr(info, "language_probability", 0.0) or 0.0), 4
                ),
                segments=segments,
            )
        except _TranscribeCancelled:
            raise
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

        self.ensure_ready()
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

    # ------------------------------------------------------------------
    # Job-based transcription with real progress + cancellation.
    #
    # A job runs the same Whisper pipeline but iterates the segment generator
    # so progress can be reported per completed audio chunk. It respects the
    # shared MAX_CONCURRENT_TRANSCRIBE semaphore and can be cancelled, which
    # stops the Whisper loop and frees the slot.
    # ------------------------------------------------------------------
    async def run_job(
        self,
        job_id: str,
        file_path: Path,
        language: Optional[str],
        job: Dict,
        cancel_event: threading.Event,
    ) -> None:
        try:
            await self._semaphore.acquire()
        except Exception:
            self._set_job(job, status="failed", error="Semaphore acquisition failed")
            return

        wav_path: Optional[Path] = None
        try:
            if cancel_event.is_set():
                self._set_job(job, status="cancelled", stage="Dibatalkan")
                return

            # Fail fast with a clear message if the model is not available.
            try:
                self.ensure_ready()
            except ModelNotLoadedException as exc:
                self._set_job(job, status="failed", stage="Gagal", error=exc.detail["error"]["message"])
                return

            self._set_job(job, status="running", stage="Mengekstrak audio", progress=2)
            started = time.perf_counter()
            logger.info("[transcribe-job %s] start file=%s language=%s", job_id, file_path, language)
            wav_path = await asyncio.to_thread(self._extract_audio_with_ffmpeg, file_path)

            if cancel_event.is_set():
                self._set_job(job, status="cancelled", stage="Dibatalkan")
                return

            self._set_job(job, stage="Mentranskripsi", progress=5)

            def on_progress(frac: float) -> None:
                if cancel_event.is_set():
                    return
                progress = int(5 + max(0.0, min(1.0, frac)) * 93)
                elapsed = time.perf_counter() - started
                eta = None
                if frac > 0.02:
                    eta = round(elapsed * (1.0 - frac) / frac, 1)
                self._set_job(job, progress=progress, eta_seconds=eta)

            result = await asyncio.to_thread(
                self._transcribe_blocking, wav_path, language, on_progress, cancel_event
            )

            elapsed_ms = int((time.perf_counter() - started) * 1000)
            if cancel_event.is_set():
                self._set_job(job, status="cancelled", stage="Dibatalkan")
                logger.info("[transcribe-job %s] cancelled after %d ms", job_id, elapsed_ms)
                return

            self._set_job(
                job,
                status="done",
                stage="Selesai",
                progress=100,
                eta_seconds=0,
                result=result.model_dump(),
                elapsed_ms=elapsed_ms,
            )
            logger.info(
                "[transcribe-job %s] done in %d ms (%d segments)",
                job_id,
                elapsed_ms,
                len(result.segments),
            )
        except _TranscribeCancelled:
            self._set_job(job, status="cancelled", stage="Dibatalkan")
            logger.info("[transcribe-job %s] cancelled", job_id)
        except Exception as exc:  # noqa: BLE001
            self._set_job(job, status="failed", stage="Gagal", error=str(exc))
            logger.warning("[transcribe-job %s] failed: %s", job_id, exc)
        finally:
            if wav_path is not None and wav_path.exists():
                try:
                    os.unlink(wav_path)
                except OSError:
                    pass
            self._semaphore.release()

    @staticmethod
    def _set_job(job: Dict, **fields) -> None:
        with _JOBS_LOCK:
            job.update(fields)


# ---------------------------------------------------------------------------
# In-memory transcription job registry
# ---------------------------------------------------------------------------

_JOBS: Dict[str, Dict] = {}
_JOBS_LOCK = threading.Lock()
_JOBS_TTL_SEC = 30 * 60

stt_service = FasterWhisperSTTService()


def _prune_jobs() -> None:
    now = time.time()
    with _JOBS_LOCK:
        for jid in list(_JOBS.keys()):
            if now - _JOBS[jid].get("created", now) > _JOBS_TTL_SEC:
                _JOBS.pop(jid, None)


def start_transcription_job(file_path: Path, language: Optional[str]) -> str:
    _prune_jobs()
    job_id = uuid.uuid4().hex
    cancel_event = threading.Event()
    job: Dict = {
        "job_id": job_id,
        "status": "queued",
        "stage": "Menunggu antrean",
        "progress": 0,
        "eta_seconds": None,
        "error": None,
        "result": None,
        "elapsed_ms": None,
        "created": time.time(),
    }
    with _JOBS_LOCK:
        _JOBS[job_id] = job
    _JOBS_CANCEL[job_id] = cancel_event
    asyncio.create_task(stt_service.run_job(job_id, file_path, language, job, cancel_event))
    return job_id


_JOBS_CANCEL: Dict[str, threading.Event] = {}


def get_transcription_job(job_id: str) -> Optional[Dict]:
    _prune_jobs()
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        return dict(job) if job else None


def cancel_transcription_job(job_id: str) -> Optional[Dict]:
    event = _JOBS_CANCEL.get(job_id)
    if event is not None:
        event.set()
    job = get_transcription_job(job_id)
    if job and job.get("status") in ("queued", "running"):
        with _JOBS_LOCK:
            stored = _JOBS.get(job_id)
            if stored:
                stored.update(status="cancelling", stage="Membatalkan")
    return get_transcription_job(job_id)


def whisper_model_name() -> str:
    return settings.WHISPER_MODEL
