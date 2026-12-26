from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.api.routers import (
    analytics,
    audit,
    auth,
    chat,
    conversations,
    documents,
    guardrails,
    invitations,
    organizations,
    settings as settings_router,
    sources,
    users,
)
from app.core.config import get_settings
from app.core.database import SessionLocal, engine
from app.core.exceptions import register_exception_handlers
from app.core.seed import seed_rbac_and_bootstrap_admin
from app.models import Base
from app.schemas.common import HealthResponse

app_settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Ensure tables exist (especially for fresh local SQLite dev) and seed RBAC baseline
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_rbac_and_bootstrap_admin(db)
    finally:
        db.close()
    yield


app = FastAPI(
    title=f"{app_settings.APP_NAME} Enterprise RAG API",
    version="1.0.0",
    description="Multi-tenant Enterprise RAG Document Intelligence API with source citations and hallucination guardrails.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=app_settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

register_exception_handlers(app)

api_prefix = app_settings.API_PREFIX.rstrip("/")
for router_module in (
    auth.router,
    users.router,
    organizations.router,
    invitations.router,
    documents.router,
    chat.router,
    conversations.router,
    sources.router,
    guardrails.router,
    analytics.router,
    settings_router.router,
    audit.router,
):
    app.include_router(router_module, prefix=api_prefix)


@app.get("/health", response_model=HealthResponse, tags=["System"])
def health_check() -> HealthResponse:
    db_status = "ok"
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception as exc:
        db_status = f"error: {exc}"
    return HealthResponse(
        status="ok" if db_status == "ok" else "degraded",
        app=app_settings.APP_NAME,
        database=db_status,
        gemini_configured=bool(
            app_settings.GEMINI_API_KEY
            and app_settings.GEMINI_API_KEY != "your-google-gemini-api-key"
        ),
        smtp_configured=app_settings.smtp_configured,
    )
