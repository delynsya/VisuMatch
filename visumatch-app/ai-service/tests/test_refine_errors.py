"""Subtitle refine endpoint must preserve the precise Gemini failure reason.

Run from ai-service:  python -m unittest tests.test_refine_errors -v
Uses a fake llm_service, so no Gemini key or network is needed.
"""
import asyncio
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from app.api import routes
from app.core.errors import (
    InvalidLLMKeyException,
    LLMModelNotFoundException,
    LLMUnavailableException,
    ServiceException,
)
from app.schemas.api_models import SubtitleRefineRequest, SubtitleSourceLine


def _request() -> SubtitleRefineRequest:
    return SubtitleRefineRequest(
        segments=[SubtitleSourceLine(start=0.0, end=2.0, text="synthetic line")],
        audio_language="en",
        subtitle_language=None,
        max_chars=42,
        max_lines=2,
    )


def _run(coro):
    return asyncio.run(coro)


class RefineErrorPassthroughTests(unittest.TestCase):
    def _call(self, exc: Exception):
        async def boom(*args, **kwargs):
            raise exc

        with patch.object(routes.llm_service, "refine_subtitles", boom):
            return _run(
                routes.refine_subtitles_endpoint(_request(), x_llm_api_key="dummy-key")
            )

    def _expect(self, exc: Exception, code: str, category: str):
        with self.assertRaises(HTTPException) as ctx:
            self._call(exc)
        detail = ctx.exception.detail
        self.assertEqual(detail["error"]["code"], code)
        self.assertEqual(detail["error"]["category"], category)
        self.assertNotIn("dummy-key", str(detail))

    def test_quota_is_preserved(self):
        self._expect(
            LLMUnavailableException("Gemini API quota/rate limit (code=429)", category="quota"),
            "LLM_UNAVAILABLE",
            "quota",
        )

    def test_slow_response_is_preserved(self):
        self._expect(
            LLMUnavailableException("Gemini API call timed out after 45s", category="slow_response"),
            "LLM_UNAVAILABLE",
            "slow_response",
        )

    def test_network_is_preserved(self):
        self._expect(
            LLMUnavailableException("Gemini network error", category="network"),
            "LLM_UNAVAILABLE",
            "network",
        )

    def test_model_not_found_is_preserved(self):
        self._expect(
            LLMModelNotFoundException("gemini-x", "detail"),
            "LLM_MODEL_NOT_FOUND",
            "model_not_found",
        )

    def test_invalid_key_is_preserved(self):
        self._expect(
            InvalidLLMKeyException("Invalid Gemini API Key"),
            "INVALID_LLM_KEY",
            "invalid_key",
        )

    def test_unexpected_error_still_becomes_generic_502(self):
        self._expect(
            RuntimeError("something odd"),
            "SUBTITLE_REFINE_FAILED",
            "api_error",
        )

    def test_missing_key_is_a_400(self):
        with self.assertRaises(ServiceException) as ctx:
            _run(routes.refine_subtitles_endpoint(_request(), x_llm_api_key=None))
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(ctx.exception.detail["error"]["code"], "LLM_KEY_NOT_CONFIGURED")


if __name__ == "__main__":
    unittest.main()
