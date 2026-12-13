"""Tests for Whisper model lifecycle / health / fallback.

Run from ai-service:  python -m unittest tests.test_stt_model -v
Uses a fake faster_whisper module so no real model is downloaded/loaded.
"""
import asyncio
import sys
import types
import unittest
from pathlib import Path

from app.core.config import settings
from app.core.errors import ModelNotLoadedException
from app.services import stt as stt_module
from app.services.stt import FasterWhisperSTTService


class _FakeWhisperModel:
    """Fake WhisperModel: raises for cuda, succeeds for cpu."""

    def __init__(self, model_name, device="auto", compute_type="default"):
        if str(device).lower() in ("cuda",):
            raise RuntimeError("Library cublas64_12.dll is not found or cannot be loaded")
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type

    def transcribe(self, *args, **kwargs):  # pragma: no cover - not used in tests
        raise NotImplementedError


def _install_fake_faster_whisper():
    fake = types.ModuleType("faster_whisper")
    fake.WhisperModel = _FakeWhisperModel
    sys.modules["faster_whisper"] = fake


def _restore_settings(**saved):
    for key, value in saved.items():
        setattr(settings, key, value)


class SttModelTests(unittest.TestCase):
    def setUp(self):
        self._saved = {
            "MOCK_MODE": settings.MOCK_MODE,
            "WHISPER_DEVICE": settings.WHISPER_DEVICE,
            "WHISPER_MODEL": settings.WHISPER_MODEL,
            "WHISPER_COMPUTE_TYPE": settings.WHISPER_COMPUTE_TYPE,
        }
        _install_fake_faster_whisper()

    def tearDown(self):
        _restore_settings(**self._saved)

    def test_model_none_raises_clear_503(self):
        settings.MOCK_MODE = False
        service = FasterWhisperSTTService()
        self.assertIsNone(service._model)
        with self.assertRaises(ModelNotLoadedException) as ctx:
            asyncio.run(service.transcribe(Path("nope.wav"), "id"))
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertEqual(ctx.exception.detail["error"]["code"], "MODEL_NOT_LOADED")
        self.assertIn("belum dimuat", ctx.exception.detail["error"]["message"])

    def test_health_is_honest_when_model_missing(self):
        settings.MOCK_MODE = False
        service = FasterWhisperSTTService()
        info = service.health_info()
        self.assertFalse(info["whisper_model_loaded"])
        self.assertFalse(info["mock_mode"])
        self.assertIn("whisper_device", info)

    def test_health_true_after_successful_load(self):
        settings.MOCK_MODE = False
        settings.WHISPER_DEVICE = "cpu"
        service = FasterWhisperSTTService()
        service.load_model()
        self.assertTrue(service.is_loaded())
        self.assertTrue(service.health_info()["whisper_model_loaded"])
        self.assertIsNone(service.health_info()["model_error"])

    def test_cuda_auto_falls_back_to_cpu(self):
        settings.MOCK_MODE = False
        settings.WHISPER_DEVICE = "auto"
        # Fake raises only for cuda; _build_model is called with settings value
        # first ("auto"), which our fake treats as non-cuda (succeeds). Force the
        # cuda failure path by requesting "cuda".
        settings.WHISPER_DEVICE = "cuda"
        service = FasterWhisperSTTService()
        service.load_model()
        self.assertTrue(service.is_loaded())
        info = service.health_info()
        self.assertEqual(info["whisper_device"], "cpu")
        self.assertIsNotNone(info["device_note"])
        self.assertIsNone(info["model_error"])

    def test_failed_load_is_recorded_not_swallowed(self):
        settings.MOCK_MODE = False
        settings.WHISPER_DEVICE = "cuda"
        # Fake that always fails (simulate CPU fallback also failing).
        fake = types.ModuleType("faster_whisper")

        class _AlwaysFail:
            def __init__(self, *a, **k):
                raise RuntimeError("boom")

        fake.WhisperModel = _AlwaysFail
        sys.modules["faster_whisper"] = fake
        service = FasterWhisperSTTService()
        service.load_model()
        self.assertFalse(service.is_loaded())
        self.assertIsNotNone(service.health_info()["model_error"])

    def test_single_shared_instance(self):
        import app.api.routes as routes
        import app.main as main

        self.assertIs(routes.stt_service, stt_module.stt_service)
        self.assertIs(main.stt_service, stt_module.stt_service)


if __name__ == "__main__":
    unittest.main()
