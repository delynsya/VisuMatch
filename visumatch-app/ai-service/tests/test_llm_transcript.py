"""Transcript clipping must apply ONLY to the B-roll keyword path.

The subtitle refine path must receive every segment verbatim (no
LLM_MAX_TRANSCRIPT_CHARS truncation). Run from ai-service:
    python -m unittest tests.test_llm_transcript -v
"""
import asyncio
import json
import unittest

from app.core.config import settings
from app.services.llm import GeminiLLMService, _clip_transcript


def _big_segments(n, words_per_seg=40):
    segs = []
    for i in range(n):
        text = " ".join(["kata"] * words_per_seg)
        segs.append({"start": float(i * 2), "end": float(i * 2 + 2), "text": text})
    return segs


class TranscriptClippingTests(unittest.TestCase):
    def setUp(self):
        self._saved = {"LLM_MAX_TRANSCRIPT_CHARS": settings.LLM_MAX_TRANSCRIPT_CHARS}
        settings.LLM_MAX_TRANSCRIPT_CHARS = 6000

    def tearDown(self):
        for key, value in self._saved.items():
            setattr(settings, key, value)

    def test_clip_transcript_keeps_head_and_tail(self):
        text, truncated = _clip_transcript("x" * 20000, 6000)
        self.assertTrue(truncated)
        self.assertLessEqual(len(text), 6000 + 8)
        self.assertIn("…", text)

    def test_refine_subtitles_does_not_truncate_segments(self):
        service = GeminiLLMService()
        captured = {}

        async def fake_full(api_key, prompt, timeout=None):
            captured["prompt"] = prompt
            # Echo back a faithful single line so validation logic is not hit here.
            return json.dumps({"lines": [{"start": 0, "end": 2, "text": "kata", "type": "lyric"}]})

        service._generate_content_full = fake_full  # type: ignore[assignment]

        # ~40 segments x 40 words x 5 chars ~ 8k+ chars, well over the cap.
        segments = _big_segments(40)
        total_chars = sum(len(s["text"]) for s in segments)
        self.assertGreater(total_chars, settings.LLM_MAX_TRANSCRIPT_CHARS)

        asyncio.run(
            service.refine_subtitles(
                segments=segments,
                audio_language="id",
                subtitle_language=None,
                max_chars=42,
                max_lines=2,
                api_key="dummy",
            )
        )

        prompt = captured["prompt"]
        # Every segment is embedded (JSON payload), so the prompt carries the full
        # transcript; no truncation ellipsis is inserted by the subtitle path.
        self.assertGreater(len(prompt), total_chars)
        self.assertNotIn(" … ", prompt)

    def test_analyze_audio_context_truncates_long_transcript(self):
        service = GeminiLLMService()
        captured = {}

        async def fake_async(api_key, prompt, timeout=None):
            captured["prompt"] = prompt
            return json.dumps(
                {
                    "overall_mood": "neutral",
                    "bpm_estimate": 100,
                    "segments": [
                        {
                            "start": 0.0,
                            "end": 10.0,
                            "keywords": ["city"],
                            "search_query": "city street",
                            "mood": "neutral",
                            "reason": "test",
                        }
                    ],
                }
            )

        service._generate_content_async = fake_async  # type: ignore[assignment]

        long_transcript = "lirik " * 4000  # ~24k chars, well over the cap
        asyncio.run(
            service.analyze_audio_context(
                song_title="Test",
                artist=None,
                genre=None,
                context_hint=None,
                transcript=long_transcript,
                duration=30.0,
                language="id",
                aspect_ratio="16:9",
                api_key="dummy",
            )
        )

        prompt = captured["prompt"]
        # The keyword prompt embeds the clipped transcript (head+tail with ellipsis).
        self.assertIn("…", prompt)
        self.assertIn('"transcript_truncated": true', prompt)


if __name__ == "__main__":
    unittest.main()
