"""Gemini model validation tests (mocked, no network, no key printed).

Run from ai-service:  python -m unittest tests.test_llm_health -v
"""

import unittest
from unittest.mock import patch

from app.core.config import settings
from app.services import llm_health


class _FakeModels:
    def __init__(self, behavior):
        self._behavior = behavior

    def get(self, model=None):  # noqa: ARG002 - mirrors the SDK signature
        return self._behavior()


class _FakeClient:
    def __init__(self, behavior):
        self.models = _FakeModels(behavior)


def _raise(exc):
    def behavior():
        raise exc

    return behavior


class GeminiModelHealthTests(unittest.TestCase):
    def setUp(self):
        llm_health.reset_state()
        self._orig_model = settings.LLM_MODEL
        settings.LLM_MODEL = "gemini-test-model"
        self._orig_timeout = settings.LLM_MODEL_CHECK_TIMEOUT_SEC
        settings.LLM_MODEL_CHECK_TIMEOUT_SEC = 2.0

    def tearDown(self):
        settings.LLM_MODEL = self._orig_model
        settings.LLM_MODEL_CHECK_TIMEOUT_SEC = self._orig_timeout

    def test_ok_status_when_model_is_available(self):
        fake = _FakeClient(lambda: object())
        with patch("google.genai.Client", return_value=fake):
            result = llm_health.check_with_key("dummy-key")
        self.assertEqual(result["llm_model_status"], llm_health.STATUS_OK)
        self.assertEqual(result["llm_model"], "gemini-test-model")
        self.assertIn("gemini-test-model", result["llm_model_message"])

    def test_not_found_status_names_llm_model(self):
        class NotFoundError(Exception):
            code = 404
            status = "NOT_FOUND"

        fake = _FakeClient(_raise(NotFoundError("model not found")))
        with patch("google.genai.Client", return_value=fake):
            result = llm_health.check_with_key("dummy-key")
        self.assertEqual(result["llm_model_status"], llm_health.STATUS_NOT_FOUND)
        self.assertIn("gemini-test-model", result["llm_model_message"])
        self.assertIn("LLM_MODEL", result["llm_model_message"])

    def test_unchecked_without_key(self):
        result = llm_health.check_with_key(None)
        self.assertEqual(result["llm_model_status"], llm_health.STATUS_UNCHECKED)
        self.assertIn("gemini-test-model", result["llm_model_message"])

    def test_unchecked_on_generic_error(self):
        fake = _FakeClient(_raise(RuntimeError("quota exceeded")))
        with patch("google.genai.Client", return_value=fake):
            result = llm_health.check_with_key("dummy-key")
        self.assertEqual(result["llm_model_status"], llm_health.STATUS_UNCHECKED)

    def test_timeout_does_not_hang(self):
        import time

        def slow():
            time.sleep(1.5)
            return object()

        fake = _FakeClient(slow)
        settings.LLM_MODEL_CHECK_TIMEOUT_SEC = 0.2
        with patch("google.genai.Client", return_value=fake):
            started = time.perf_counter()
            result = llm_health.check_with_key("dummy-key")
            elapsed = time.perf_counter() - started
        self.assertEqual(result["llm_model_status"], llm_health.STATUS_UNCHECKED)
        self.assertLess(elapsed, 1.0, "check must be bounded by the timeout")

    def test_never_returns_the_api_key(self):
        secret = "SUPER-SECRET-KEY-123"

        class NotFoundError(Exception):
            code = 404

        fake = _FakeClient(_raise(NotFoundError(f"bad key {secret}")))
        with patch("google.genai.Client", return_value=fake):
            result = llm_health.check_with_key(secret)
        for value in result.values():
            self.assertNotIn(secret, str(value or ""))

    def test_startup_without_key_is_unchecked_and_does_not_raise(self):
        settings.LLM_API_KEY = ""
        llm_health.start_background_check()
        self.assertEqual(
            llm_health.health_fields()["llm_model_status"],
            llm_health.STATUS_UNCHECKED,
        )


if __name__ == "__main__":
    unittest.main()
