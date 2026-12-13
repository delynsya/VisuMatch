"""Synthetic tests for the cheap Silero-VAD pre-decision (no audio/model).

Run from ai-service:  python -m unittest tests.test_stt_vad -v
"""
import unittest

from app.core.config import settings
from app.services.stt import _should_skip_vad


class VadPreDecisionTests(unittest.TestCase):
    def setUp(self):
        self._saved = {
            "WHISPER_VAD_MIN_SPEECH_RATIO": settings.WHISPER_VAD_MIN_SPEECH_RATIO,
            "WHISPER_VAD_COVERAGE_GUARD": settings.WHISPER_VAD_COVERAGE_GUARD,
            "WHISPER_VAD_MAX_INTRO_RATIO": settings.WHISPER_VAD_MAX_INTRO_RATIO,
        }
        settings.WHISPER_VAD_MIN_SPEECH_RATIO = 0.15
        settings.WHISPER_VAD_COVERAGE_GUARD = 0.6
        settings.WHISPER_VAD_MAX_INTRO_RATIO = 0.3

    def tearDown(self):
        for key, value in self._saved.items():
            setattr(settings, key, value)

    def test_skips_vad_when_no_speech_regions(self):
        # Hindia case: Silero classifies the whole song as non-speech.
        coverage = {"regions": 0, "speech_total": 0.0, "first_start": 0.0, "last_end": 0.0, "ratio": 0.0}
        self.assertTrue(_should_skip_vad(coverage, 349.0))

    def test_skips_vad_when_only_tail_kept(self):
        # VAD keeps only the tail (intro vocals dropped) -> low ratio.
        coverage = {"regions": 3, "speech_total": 40.0, "first_start": 300.0, "last_end": 340.0, "ratio": 0.11}
        self.assertTrue(_should_skip_vad(coverage, 349.0))

    def test_skips_vad_when_first_speech_starts_late(self):
        # "Appears only near the end": healthy ratio/end but intro is dropped.
        coverage = {"regions": 10, "speech_total": 134.0, "first_start": 210.0, "last_end": 344.0, "ratio": 0.38}
        self.assertTrue(_should_skip_vad(coverage, 349.0))

    def test_skips_vad_when_transcript_would_end_early(self):
        coverage = {"regions": 5, "speech_total": 120.0, "first_start": 10.0, "last_end": 150.0, "ratio": 0.43}
        self.assertTrue(_should_skip_vad(coverage, 349.0))

    def test_keeps_vad_when_coverage_is_healthy(self):
        coverage = {"regions": 20, "speech_total": 180.0, "first_start": 12.0, "last_end": 330.0, "ratio": 0.52}
        self.assertFalse(_should_skip_vad(coverage, 349.0))

    def test_does_not_skip_when_analysis_unavailable(self):
        self.assertFalse(_should_skip_vad(None, 349.0))


if __name__ == "__main__":
    unittest.main()
