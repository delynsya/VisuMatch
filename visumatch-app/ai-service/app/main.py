import logging
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from app.api.routes import router as api_router
from app.services.stt import stt_service
from app.services import llm_health
from app.core.config import settings
from app.core.errors import ServiceException
from app.schemas.api_models import HealthResponse

logging.basicConfig(
    level=logging.DEBUG if settings.BROLL_DEBUG else logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s - %(message)s"
)
logger = logging.getLogger("ai_service")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Model Whisper dimuat sekali saat startup (single shared instance).
    logger.info(
        "Initializing STT model (model=%s device=%s compute_type=%s mock=%s)...",
        settings.WHISPER_MODEL,
        settings.WHISPER_DEVICE,
        settings.WHISPER_COMPUTE_TYPE,
        settings.MOCK_MODE,
    )
    stt_service.load_model()
    if settings.MOCK_MODE:
        logger.info("STT: MOCK_MODE aktif; transkripsi memakai data tiruan.")
    elif stt_service.is_loaded():
        logger.info(
            "STT model loaded successfully (device efektif=%s).",
            stt_service.health_info().get("whisper_device"),
        )
    else:
        logger.error(
            "STT model FAILED to load: %s",
            stt_service.health_info().get("model_error"),
        )
    # Lightweight, non-blocking Gemini model validation (models.get, no generate
    # quota). Reports through /health; never blocks startup and never logs a key.
    llm_health.start_background_check()
    yield


app = FastAPI(
    title="VisuMatch AI Service",
    version="1.0.0",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan
)


# Exception Handlers to match CONTRACT.md {"error": {"code": "...", "message": "..."}}
@app.exception_handler(ServiceException)
async def service_exception_handler(request: Request, exc: ServiceException):
    return JSONResponse(
        status_code=exc.status_code,
        content=exc.detail
    )


@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    first_error = exc.errors()[0] if exc.errors() else {"msg": "Validation error"}
    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": f"{first_error.get('loc', ['field'])[-1]}: {first_error.get('msg')}"
            }
        }
    )


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.error("Unhandled server error", exc_info=exc)
    return JSONResponse(
        status_code=500,
        content={
            "error": {
                "code": "INTERNAL_SERVER_ERROR",
                "message": "An unexpected internal server error occurred"
            }
        }
    )


# Health check endpoint (No Auth Required)
@app.get("/health", response_model=HealthResponse)
async def health_check():
    return HealthResponse(
        status="ok",
        **stt_service.health_info(),
        **llm_health.health_fields(),
    )


# Include authenticated v1 routes
app.include_router(api_router)
