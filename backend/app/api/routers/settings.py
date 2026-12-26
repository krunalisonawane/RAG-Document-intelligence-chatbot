from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.models import OrganizationSettings
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/settings", tags=["Settings"])
settings = get_settings()


class SettingsUpdateRequest(BaseModel):
    organization_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    default_language: Optional[str] = Field(default=None, max_length=40)
    timezone: Optional[str] = Field(default=None, max_length=64)
    llm_model: Optional[str] = Field(default=None, max_length=80)
    embedding_model: Optional[str] = Field(default=None, max_length=80)
    temperature: Optional[float] = Field(default=None, ge=0.0, le=2.0)
    max_chunks: Optional[int] = Field(default=None, ge=1, le=20)
    similarity_threshold: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    session_timeout_minutes: Optional[int] = Field(default=None, ge=5, le=1440)
    default_access_policy: Optional[str] = Field(default=None, pattern="^(org_wide|restricted)$")
    max_file_size_mb: Optional[int] = Field(default=None, ge=1, le=25)
    guardrail_policies: Optional[Dict[str, Any]] = None
    notification_prefs: Optional[Dict[str, Any]] = None


def _get_or_create_settings(db: Session, ctx: OrgContext) -> OrganizationSettings:
    org_settings = db.scalar(
        select(OrganizationSettings).where(OrganizationSettings.organization_id == ctx.organization.id)
    )
    if not org_settings:
        org_settings = OrganizationSettings(
            organization_id=ctx.organization.id,
            llm_model=settings.GEMINI_MODEL,
            embedding_model=settings.GEMINI_EMBEDDING_MODEL,
            max_file_size_mb=settings.MAX_FILE_SIZE_MB,
            guardrail_policies_json={
                "only_retrieved_documents": True,
                "require_citations": True,
                "reject_unsupported_claims": True,
                "reject_unrelated_questions": True,
                "enforce_evidence_threshold": True,
                "display_fallback_on_insufficient": True,
                "prompt_injection_protection": True,
                "min_evidence_score": 55,
            },
            notification_prefs_json={
                "document_upload": True,
                "indexing_complete": True,
                "guardrail_alerts": True,
            },
        )
        db.add(org_settings)
        db.commit()
        db.refresh(org_settings)
    return org_settings


def _serialize_settings(ctx: OrgContext, s: OrganizationSettings) -> dict:
    return {
        "organization_id": str(ctx.organization.id),
        "organization_name": ctx.organization.name,
        "logo_data": ctx.organization.logo_data,
        "default_language": s.default_language,
        "timezone": s.timezone,
        "llm_model": s.llm_model,
        "embedding_model": s.embedding_model,
        "temperature": s.temperature,
        "max_chunks": s.max_chunks,
        "similarity_threshold": s.similarity_threshold,
        "session_timeout_minutes": s.session_timeout_minutes,
        "default_access_policy": s.default_access_policy,
        "max_file_size_mb": s.max_file_size_mb,
        "guardrail_policies": s.guardrail_policies_json,
        "notification_prefs": s.notification_prefs_json,
        "system_status": {
            "gemini_configured": bool(
                settings.GEMINI_API_KEY and settings.GEMINI_API_KEY != "your-google-gemini-api-key"
            ),
            "smtp_configured": settings.smtp_configured,
            "max_upload_limit_mb": settings.MAX_FILE_SIZE_MB,
            "embedding_fallback_enabled": settings.EMBEDDING_FALLBACK_LOCAL,
            "available_models": ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.1-flash-lite"],
            "available_embedding_models": ["gemini-embedding-001", "gemini-embedding-2"],
        },
    }


@router.get("")
def get_organization_settings(
    ctx: OrgContext = Depends(require_permission("settings:view")),
    db: Session = Depends(get_db),
) -> dict:
    s = _get_or_create_settings(db, ctx)
    return _serialize_settings(ctx, s)


@router.put("")
def update_organization_settings(
    payload: SettingsUpdateRequest,
    ctx: OrgContext = Depends(require_permission("settings:manage")),
    db: Session = Depends(get_db),
) -> dict:
    s = _get_or_create_settings(db, ctx)
    if payload.organization_name is not None:
        ctx.organization.name = payload.organization_name.strip()
    if payload.default_language is not None:
        s.default_language = payload.default_language
    if payload.timezone is not None:
        s.timezone = payload.timezone
    if payload.llm_model is not None:
        s.llm_model = payload.llm_model
    if payload.embedding_model is not None:
        s.embedding_model = payload.embedding_model
    if payload.temperature is not None:
        s.temperature = payload.temperature
    if payload.max_chunks is not None:
        s.max_chunks = payload.max_chunks
    if payload.similarity_threshold is not None:
        s.similarity_threshold = payload.similarity_threshold
    if payload.session_timeout_minutes is not None:
        s.session_timeout_minutes = payload.session_timeout_minutes
    if payload.default_access_policy is not None:
        s.default_access_policy = payload.default_access_policy
    if payload.max_file_size_mb is not None:
        s.max_file_size_mb = payload.max_file_size_mb
    if payload.guardrail_policies is not None:
        merged = dict(s.guardrail_policies_json or {})
        merged.update(payload.guardrail_policies)
        s.guardrail_policies_json = merged
    if payload.notification_prefs is not None:
        merged_n = dict(s.notification_prefs_json or {})
        merged_n.update(payload.notification_prefs)
        s.notification_prefs_json = merged_n

    record_audit_log(
        db,
        action="settings.updated",
        resource_type="organization_settings",
        resource_id=str(ctx.organization.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        commit=True,
    )
    db.refresh(s)
    return _serialize_settings(ctx, s)
