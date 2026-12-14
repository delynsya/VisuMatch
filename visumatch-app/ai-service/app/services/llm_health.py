"""Lightweight Gemini model validation.

The LLM model name is configurable (``LLM_MODEL``). If it points at a model the
API key cannot use (a retired/misspelled id), every Gemini call silently falls
back to the rule-based path. This module makes that visible:

- at startup (background, never blocking) it tries a cheap ``models.get`` call,
- ``/health`` reports the cached result,
- ``POST /v1/llm/check`` lets the caller validate the key it actually uses.

It never calls ``generate_content`` (no quota spent) and never logs or returns
the API key.
"""

import logging
import threading
import time
from typing import Dict, Optional

from app.core.config import settings

logger = logging.getLogger("ai_service.llm_health")

STATUS_OK = "ok"
STATUS_NOT_FOUND = "tidak ditemukan"
STATUS_UNCHECKED = "tidak dapat diperiksa"

_LOCK = threading.Lock()
_STATE: Dict[str, Optional[str]] = {
    "llm_model": settings.LLM_MODEL,
    "llm_model_status": STATUS_UNCHECKED,
    "llm_model_message": None,
    "llm_model_checked_at": None,
}


def _set_state(status: str, message: Optional[str]) -> None:
    with _LOCK:
        _STATE["llm_model"] = settings.LLM_MODEL
        _STATE["llm_model_status"] = status
        _STATE["llm_model_message"] = message
        _STATE["llm_model_checked_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def health_fields() -> Dict[str, Optional[str]]:
    """Snapshot for ``/health`` (copy, so callers cannot mutate the state)."""
    with _LOCK:
        return dict(_STATE)


def reset_state() -> None:
    """Test/ops helper: return to the initial "unchecked" state."""
    _set_state(
        STATUS_UNCHECKED,
        f"LLM_MODEL='{settings.LLM_MODEL}' belum diperiksa.",
    )


def _classify_error(exc: Exception) -> str:
    """Map a provider exception to a category without exposing the key."""
    text = str(exc).lower()
    code = getattr(exc, "code", None)
    status_text = str(getattr(exc, "status", "") or "").lower()
    if code == 404 or "not found" in text or "not_found" in text or status_text == "not_found":
        return "not_found"
    if "api key" in text or "unauthorized" in text or "permission" in text or code in (401, 403):
        return "invalid_key"
    if "quota" in text or "resource_exhausted" in text or code == 429:
        return "quota"
    if "timeout" in text or "timed out" in text:
        return "timeout"
    if any(key in text for key in ("network", "connection", "getaddrinfo", "dns")):
        return "network"
    return "api_error"


def _check_blocking(api_key: str) -> None:
    """Run ``models.get`` for ``LLM_MODEL`` and cache the outcome."""
    model = settings.LLM_MODEL
    try:
        from google import genai

        client = genai.Client(api_key=api_key)
        client.models.get(model=model)
    except Exception as exc:  # noqa: BLE001 - any failure is reported, never raised
        category = _classify_error(exc)
        if category == "not_found":
            message = (
                f"LLM_MODEL='{model}' tidak ditemukan untuk API key ini. "
                f"Periksa nilai LLM_MODEL di ai-service/.env."
            )
            _set_state(STATUS_NOT_FOUND, message)
            logger.warning("LLM model check: %s", message)
        else:
            message = (
                f"LLM_MODEL='{model}' tidak dapat diperiksa ({category}). "
                f"Periksa koneksi/API key; perapian akan memakai mode cadangan bila gagal."
            )
            _set_state(STATUS_UNCHECKED, message)
            logger.info("LLM model check: %s", message)
        return

    message = f"LLM_MODEL='{model}' tersedia."
    _set_state(STATUS_OK, message)
    logger.info("LLM model check: %s", message)


def check_with_key(api_key: Optional[str], timeout_sec: Optional[float] = None) -> Dict[str, Optional[str]]:
    """Validate ``LLM_MODEL`` with a specific key (bounded by ``timeout_sec``)."""
    if not api_key:
        message = (
            f"LLM_MODEL='{settings.LLM_MODEL}' tidak dapat diperiksa: tidak ada API key "
            f"(key dikirim per permintaan oleh core-api)."
        )
        _set_state(STATUS_UNCHECKED, message)
        return health_fields()

    limit = max(0.5, float(timeout_sec or settings.LLM_MODEL_CHECK_TIMEOUT_SEC or 5.0))
    done = threading.Event()

    def worker() -> None:
        try:
            _check_blocking(api_key)
        finally:
            done.set()

    thread = threading.Thread(target=worker, name="llm-model-check", daemon=True)
    thread.start()
    if not done.wait(limit):
        message = (
            f"LLM_MODEL='{settings.LLM_MODEL}' tidak dapat diperiksa: pemeriksaan "
            f"melebihi {limit:.1f} dtk (tidak menggantung)."
        )
        _set_state(STATUS_UNCHECKED, message)
        logger.warning("LLM model check: %s", message)
    return health_fields()


def start_background_check() -> None:
    """Kick off a non-blocking startup check when a key is available.

    The ai-service normally receives the Gemini key per request, so unless
    ``LLM_API_KEY``/``GEMINI_API_KEY`` is configured here the status stays
    "tidak dapat diperiksa" and core-api can validate its own key via
    ``POST /v1/llm/check``.
    """
    if not settings.LLM_MODEL_CHECK_ON_STARTUP:
        return
    key = (settings.LLM_API_KEY or "").strip()
    if not key:
        _set_state(
            STATUS_UNCHECKED,
            f"LLM_MODEL='{settings.LLM_MODEL}' tidak dapat diperiksa saat startup: "
            f"tidak ada API key di ai-service (validasi lewat POST /v1/llm/check).",
        )
        logger.info("LLM model check: dilewati (tidak ada API key di ai-service).")
        return

    def runner() -> None:
        check_with_key(key)

    threading.Thread(target=runner, name="llm-model-check-startup", daemon=True).start()
