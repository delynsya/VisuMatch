"""Word-timestamp passthrough test for the STT service.

Run from ai-service:  python -m unittest tests.test_stt_words -v
Uses a fake faster_whisper model, so no real model/audio is needed.
"""
import sys
import types
import unittest
from pathlib import Path

from app.core.config import settings
from app.services.stt import FasterWhisperSTTService


class _Word:
    def __init__(self, start, end, word, probability):
        self.start = start
        self.end = end
        self.word = word
        self.probability = probability


class _Seg:
    def __init__(self, start, end, text, words):
        self.start = start
        self.end = end
        self.text = text
        self.avg_logprob = -0.3
        self.no_speech_prob = 0.05
        self.compression_ratio = 1.2
        self.words = words


class _Info:
    def __init__(self, duration):
        self.duration = duration
        self.language = "id"
        self.language_probability = 0.99


class _FakeModel:
    def transcribe(self, *args, **kwargs):
        assert kwargs.get("word_timestamps") is True, "word_timestamps must be enabled"
        seg = _Seg(
            0.0,
            10.0,
            " halo dunia ",
            [_Word(1.0, 1.4, " halo", 0.9), _Word(1.5, 2.0, " dunia", 0.8)],
        )
        return iter([seg]), _Info(10.0)


def _install_fake_faster_whisper():
    fake = types.ModuleType("faster_whisper")
    fake.WhisperModel = _FakeModel
    sys.modules["faster_whisper"] = fake


class SttWordTimestampTests(unittest.TestCase):
    def setUp(self):
        self._saved = {
            "MOCK_MODE": settings.MOCK_MODE,
            "WHISPER_VAD_FILTER": settings.WHISPER_VAD_FILTER,
        }
        _install_fake_faster_whisper()

    def tearDown(self):
        for key, value in self._saved.items():
            setattr(settings, key, value)

    def test_words_are_returned_with_timestamps_and_probability(self):
        settings.MOCK_MODE = False
        settings.WHISPER_VAD_FILTER = "false"
        service = FasterWhisperSTTService()
        service._model = _FakeModel()
        result = service._transcribe_blocking(Path("nope.wav"), "id")
        self.assertEqual(result.language, "id")
        self.assertEqual(len(result.segments), 1)
        seg = result.segments[0]
        self.assertEqual(seg.text, "halo dunia")
        self.assertEqual(len(seg.words), 2)
        self.assertEqual(seg.words[0].word, "halo")
        self.assertAlmostEqual(seg.words[0].start, 1.0, places=2)
        self.assertAlmostEqual(seg.words[1].end, 2.0, places=2)
        self.assertAlmostEqual(seg.words[0].probability, 0.9, places=3)


if __name__ == "__main__":
    unittest.main()
