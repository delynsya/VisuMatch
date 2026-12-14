"""Tail-recovery guard tests (mocked model + VAD, no audio/network).

Run from ai-service:  python -m unittest tests.test_stt_tail_recovery -v
"""

import tempfile
import types
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from app.core.config import settings
from app.schemas.api_models import TranscribeSegment
from app.services import stt as sttmod
from app.services.stt import FasterWhisperSTTService


def _write_silence_wav(path: Path, seconds: float = 30.0, sr: int = 16000) -> None:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(b"\x00\x00" * int(seconds * sr))


class FakeSegment:
    def __init__(self, start, end, text, no_speech=0.5, logprob=-0.3, compression=1.0):
        self.start = start
        self.end = end
        self.text = text
        self.avg_logprob = logprob
        self.no_speech_prob = no_speech
        self.compression_ratio = compression
        self.words = []


class FakeModel:
    def __init__(self, tail_segments):
        self._tail_segments = tail_segments
        self.calls = []

    def transcribe(self, path, **kwargs):
        self.calls.append(kwargs)
        return iter(self._tail_segments), types.SimpleNamespace(duration=30.0)


class TailRecoveryTests(unittest.TestCase):
    def setUp(self):
        self._orig = (
            settings.WHISPER_TAIL_RETRY,
            settings.WHISPER_TAIL_RETRY_MIN_GAP_SEC,
            settings.WHISPER_TAIL_RETRY_PAD_SEC,
        )
        settings.WHISPER_TAIL_RETRY = True
        settings.WHISPER_TAIL_RETRY_MIN_GAP_SEC = 8.0
        settings.WHISPER_TAIL_RETRY_PAD_SEC = 1.0
        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.close()
        self.wav = Path(tmp.name)
        _write_silence_wav(self.wav, 30.0)
        self.service = FasterWhisperSTTService()

    def tearDown(self):
        (
            settings.WHISPER_TAIL_RETRY,
            settings.WHISPER_TAIL_RETRY_MIN_GAP_SEC,
            settings.WHISPER_TAIL_RETRY_PAD_SEC,
        ) = self._orig
        try:
            self.wav.unlink()
        except OSError:
            pass

    def _existing(self):
        return [TranscribeSegment(start=0.0, end=10.0, text="kept line")]

    def test_recovers_new_tail_segment_when_gap_has_speech(self):
        self.service._model = FakeModel([FakeSegment(0.5, 2.0, "tail line")])
        with patch.object(sttmod, "_tail_has_audio", return_value=True), patch.object(
            sttmod, "_vad_coverage_slice", return_value={"ratio": 0.2, "regions": 1}
        ):
            recovered = self.service._recover_tail(
                self.wav, "id", from_s=12.0, duration=30.0, existing=self._existing()
            )
        self.assertEqual(len(recovered), 1)
        self.assertTrue(recovered[0].low_confidence)
        self.assertGreaterEqual(recovered[0].start, 11.5)

    def test_vad_zero_ratio_gate_blocks_instrumental(self):
        with patch.object(
            sttmod, "_vad_coverage_slice", return_value={"ratio": 0.0, "regions": 0}
        ):
            vad = sttmod._vad_coverage_slice(self.wav, 10.0, 30.0)
        self.assertEqual(vad["ratio"], 0.0)

    def test_drops_hallucination(self):
        self.service._model = FakeModel(
            [
                FakeSegment(0.5, 2.0, "terima kasih sudah menonton"),
                FakeSegment(3.0, 5.0, "real tail words"),
            ]
        )
        with patch.object(sttmod, "_tail_has_audio", return_value=True), patch.object(
            sttmod, "_vad_coverage_slice", return_value={"ratio": 0.2, "regions": 1}
        ):
            recovered = self.service._recover_tail(
                self.wav, "id", from_s=12.0, duration=30.0, existing=self._existing()
            )
        self.assertEqual(len(recovered), 1)
        self.assertIn("real", recovered[0].text)

    def test_never_overlaps_existing_segments(self):
        self.service._model = FakeModel([FakeSegment(0.5, 2.0, "overlap line")])
        existing = [TranscribeSegment(start=11.0, end=20.0, text="kept")]
        with patch.object(sttmod, "_tail_has_audio", return_value=True), patch.object(
            sttmod, "_vad_coverage_slice", return_value={"ratio": 0.2, "regions": 1}
        ):
            recovered = self.service._recover_tail(
                self.wav, "id", from_s=12.0, duration=30.0, existing=existing
            )
        self.assertEqual(recovered, [])

    def test_high_compression_is_dropped(self):
        self.service._model = FakeModel(
            [FakeSegment(0.5, 2.0, "looping words here", compression=2.9)]
        )
        with patch.object(sttmod, "_tail_has_audio", return_value=True), patch.object(
            sttmod, "_vad_coverage_slice", return_value={"ratio": 0.2, "regions": 1}
        ):
            recovered = self.service._recover_tail(
                self.wav, "id", from_s=12.0, duration=30.0, existing=self._existing()
            )
        self.assertEqual(recovered, [])


if __name__ == "__main__":
    unittest.main()
