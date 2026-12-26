from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.models import GuardrailLog, OrganizationSettings, User
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/guardrails", tags=["Guardrails"])


class GuardrailPoliciesUpdateRequest(BaseModel):
    policies: Dict[str, Any]
    similarity_threshold: Optional[float] = None


@router.get("/summary")
def get_guardrail_summary(
    days: int = Query(default=30, ge=1, le=365),
    ctx: OrgContext = Depends(require_permission("guardrails:view")),
    db: Session = Depends(get_db),
) -> dict:
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    rows = db.scalars(
        select(GuardrailLog).where(
            GuardrailLog.organization_id == ctx.organization.id,
            GuardrailLog.created_at >= cutoff,
        )
    ).all()

    total = len(rows)
    verified = sum(1 for r in rows if r.verdict == "Verified")
    needs_review = sum(1 for r in rows if r.verdict == "Needs Review")
    rejected = sum(1 for r in rows if r.verdict == "Rejected")

    org_settings = db.scalar(
        select(OrganizationSettings).where(OrganizationSettings.organization_id == ctx.organization.id)
    )
    policies = org_settings.guardrail_policies_json if org_settings else {}
    threshold = org_settings.similarity_threshold if org_settings else 0.25

    return {
        "days": days,
        "total_validated": total,
        "verified_count": verified,
        "needs_review_count": needs_review,
        "rejected_count": rejected,
        "unsupported_rate": round((rejected / total) * 100, 1) if total else 0.0,
        "verification_rate": round((verified / total) * 100, 1) if total else 0.0,
        "policies": policies,
        "similarity_threshold": threshold,
    }


@router.get("/logs")
def list_guardrail_logs(
    status_filter: Optional[str] = Query(default=None, alias="status"),
    search: Optional[str] = None,
    days: int = Query(default=30, ge=1, le=365),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=10, ge=1, le=100),
    ctx: OrgContext = Depends(require_permission("guardrails:view")),
    db: Session = Depends(get_db),
) -> dict:
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    stmt = select(GuardrailLog).where(
        GuardrailLog.organization_id == ctx.organization.id,
        GuardrailLog.created_at >= cutoff,
    )
    if status_filter and status_filter != "All statuses":
        stmt = stmt.where(GuardrailLog.verdict == status_filter)
    if search:
        stmt = stmt.where(GuardrailLog.question.ilike(f"%{search.strip()}%"))

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(
        stmt.order_by(GuardrailLog.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).all()

    user_ids = {r.user_id for r in rows if r.user_id}
    users_by_id = (
        {u.id: u.full_name for u in db.scalars(select(User).where(User.id.in_(user_ids))).all()}
        if user_ids
        else {}
    )

    return {
        "items": [
            {
                "id": str(r.id),
                "question": r.question,
                "answer_preview": r.answer_preview,
                "user": users_by_id.get(r.user_id, "System") if r.user_id else "System",
                "verdict": r.verdict,
                "confidence_score": r.confidence_score,
                "relevance_score": r.relevance_score,
                "injection_detected": r.injection_detected,
                "unsupported_claims_detected": r.unsupported_claims_detected,
                "citation_valid": r.citation_valid,
                "failure_reason": r.failure_reason,
                "citations": (r.citations_json or {}).get("citations", []),
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": int(total),
        "page": page,
        "page_size": page_size,
    }


@router.put("/policies")
def update_guardrail_policies(
    payload: GuardrailPoliciesUpdateRequest,
    ctx: OrgContext = Depends(require_permission("guardrails:manage")),
    db: Session = Depends(get_db),
) -> dict:
    org_settings = db.scalar(
        select(OrganizationSettings).where(OrganizationSettings.organization_id == ctx.organization.id)
    )
    if not org_settings:
        org_settings = OrganizationSettings(organization_id=ctx.organization.id)
        db.add(org_settings)

    merged = dict(org_settings.guardrail_policies_json or {})
    merged.update(payload.policies)
    org_settings.guardrail_policies_json = merged
    if payload.similarity_threshold is not None:
        org_settings.similarity_threshold = max(0.0, min(1.0, payload.similarity_threshold))

    record_audit_log(
        db,
        action="guardrails.policies_updated",
        resource_type="organization_settings",
        resource_id=str(ctx.organization.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"policies": merged},
        commit=True,
    )
    return {
        "policies": org_settings.guardrail_policies_json,
        "similarity_threshold": org_settings.similarity_threshold,
    }
