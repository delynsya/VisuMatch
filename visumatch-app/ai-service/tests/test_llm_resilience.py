"""Gemini resilience tests: retry/backoff + clear fallback categories.

All providers are mocked; nothing touches the network and no key is printed.

Run from ai-service:  python -m unittest tests.test_llm_resilience -v
"""

import asyncio
import unittest
from unittest.mock import AsyncMock, patch

from app.core.config import settings
from app.core.errors import LLMUnavailableException, LLMModelNotFoundException
from app.services import llm as llm_module
from app.services.llm import (
    GeminiLLMService,
    is_retryable_llm_error,
    llm_error_category,
    llm_fallback_label,
)


class _FakeModels:
    def __init__(self, error):
        self._error = error

    def generate_content(self, model=None, contents=None):  # noqa: ARG002
        raise self._error


class _FakeClient:
    def __init__(self, error):
        self.models = _FakeModels(error)


class _FakeApiError(Exception):
    def __init__(self, code, status, message):
        super().__init__(message)
        self.code = code
        self.status = status
        self.message = message


def _busy() -> LLMUnavailableException:
    return LLMUnavailableException("Gemini sedang sibuk", category="busy")


def _quota() -> LLMUnavailableException:
    return LLMUnavailableException("quota", category="quota")


class _RetryTestCase(unittest.TestCase):
    def setUp(self):
        self.service = GeminiLLMService()
        self.sleeps = []

    def _patch(self):
        async def fake_sleep(delay):
            self.sleeps.append(delay)

        return [
            patch.object(settings, "LLM_RETRY_MAX_ATTEMPTS", 2),
            patch.object(settings, "LLM_RETRY_BASE_DELAY_SEC", 2.0),
            patch.object(settings, "LLM_RETRY_MAX_DELAY_SEC", 6.0),
            patch.object(settings, "LLM_RETRY_BUDGET_SEC", 20.0),
            patch.object(asyncio, "sleep", fake_sleep),
        ]


class RetryBehaviorTests(_RetryTestCase):
    def _run(self, side_effect):
        patches = self._patch()
        for p in patches:
            p.start()
        try:
            with patch.object(
                self.service,
                "_generate_content_async",
                new=AsyncMock(side_effect=side_effect),
            ):
                return asyncio.run(
                    self.service._generate_audio_context_with_retry("k", "prompt", 5.0)
                )
        finally:
            for p in reversed(patches):
                p.stop()

    def test_busy_then_success_retries_with_escalating_backoff(self):
        result = self._run([_busy(), _busy(), "plan-json"])
        self.assertEqual(result, "plan-json")
        # Two retries with 2s then 4s (2 * 2^attempt).
        self.assertEqual(self.sleeps, [2.0, 4.0])

    def test_persistent_busy_raises_after_max_attempts(self):
        with self.assertRaises(LLMUnavailableException) as ctx:
            self._run([_busy(), _busy(), _busy()])
        self.assertEqual(llm_error_category(ctx.exception), "busy")
        self.assertEqual(len(self.sleeps), 2)

    def test_quota_is_retried_then_reported(self):
        with self.assertRaises(LLMUnavailableException) as ctx:
            self._run([_quota(), _quota(), _quota()])
        self.assertEqual(llm_error_category(ctx.exception), "quota")
        self.assertEqual(len(self.sleeps), 2)

    def test_model_not_found_is_never_retried(self):
        with self.assertRaises(LLMModelNotFoundException):
            self._run([LLMModelNotFoundException("gemini-x")])
        self.assertEqual(self.sleeps, [])

    def test_total_budget_prevents_extra_attempts(self):
        # A tiny budget leaves no room to sleep, so it fails after one attempt.
        patches = self._patch()
        patches.append(patch.object(settings, "LLM_RETRY_BUDGET_SEC", 1.0))
        for p in patches:
            p.start()
        try:
            with patch.object(
                self.service,
                "_generate_content_async",
                new=AsyncMock(side_effect=[_busy(), _busy()]),
            ) as call:
                with self.assertRaises(LLMUnavailableException):
                    asyncio.run(
                        self.service._generate_audio_context_with_retry("k", "prompt", 0.5)
                    )
            self.assertEqual(call.await_count, 1)
            self.assertEqual(self.sleeps, [])
        finally:
            for p in reversed(patches):
                p.stop()


class BusyClassificationTests(unittest.TestCase):
    def test_high_demand_is_classified_as_busy(self):
        error = _FakeApiError(503, "UNAVAILABLE", "The model is experiencing high demand")
        with patch.object(llm_module.genai_errors, "APIError", _FakeApiError), patch.object(
            llm_module.genai, "Client", lambda api_key=None: _FakeClient(error)
        ):
            with self.assertRaises(LLMUnavailableException) as ctx:
                asyncio.run(
                    GeminiLLMService()._generate_content_async("k", "prompt", timeout=5.0)
                )
        self.assertEqual(llm_error_category(ctx.exception), "busy")
        self.assertTrue(is_retryable_llm_error(ctx.exception))

    def test_quota_429_is_classified_as_quota(self):
        error = _FakeApiError(429, "RESOURCE_EXHAUSTED", "quota exceeded")
        with patch.object(llm_module.genai_errors, "APIError", _FakeApiError), patch.object(
            llm_module.genai, "Client", lambda api_key=None: _FakeClient(error)
        ):
            with self.assertRaises(LLMUnavailableException) as ctx:
                asyncio.run(
                    GeminiLLMService()._generate_content_async("k", "prompt", timeout=5.0)
                )
        self.assertEqual(llm_error_category(ctx.exception), "quota")


class FallbackLabelTests(unittest.TestCase):
    def test_labels_cover_every_category(self):
        self.assertEqual(llm_fallback_label(_busy()), "sibuk")
        self.assertEqual(llm_fallback_label(_quota()), "kuota")
        self.assertEqual(
            llm_fallback_label(
                LLMUnavailableException("net", category="network")
            ),
            "jaringan",
        )
        self.assertEqual(
            llm_fallback_label(LLMModelNotFoundException("gemini-x")),
            "model tidak ditemukan",
        )

    def test_retryable_categories(self):
        self.assertTrue(is_retryable_llm_error(_busy()))
        self.assertTrue(is_retryable_llm_error(_quota()))
        self.assertFalse(is_retryable_llm_error(LLMModelNotFoundException("x")))


if __name__ == "__main__":
    unittest.main()

