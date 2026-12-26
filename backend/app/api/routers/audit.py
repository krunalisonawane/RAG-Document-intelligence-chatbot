from typing import Optional

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.models import AuditLog, User

router = APIRouter(prefix="/audit", tags=["Audit Logs"])


@router.get("")
def list_audit_logs(
    action: Optional[str] = None,
    resource_type: Optional[str] = None,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    ctx: OrgContext = Depends(require_permission("audit:view")),
    db: Session = Depends(get_db),
) -> dict:
    stmt = select(AuditLog).where(AuditLog.organization_id == ctx.organization.id)
    if action:
        stmt = stmt.where(AuditLog.action.ilike(f"%{action.strip()}%"))
    if resource_type:
        stmt = stmt.where(AuditLog.resource_type == resource_type.strip())

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = db.scalars(
        stmt.order_by(AuditLog.created_at.desc()).offset((page - 1) * page_size).limit(page_size)
    ).all()

    user_ids = {r.user_id for r in rows if r.user_id}
    users_by_id = (
        {u.id: {"name": u.full_name, "email": u.email} for u in db.scalars(select(User).where(User.id.in_(user_ids))).all()}
        if user_ids
        else {}
    )

    return {
        "items": [
            {
                "id": str(r.id),
                "organization_id": str(r.organization_id) if r.organization_id else None,
                "user_id": str(r.user_id) if r.user_id else None,
                "user_name": users_by_id.get(r.user_id, {}).get("name") if r.user_id else None,
                "user_email": users_by_id.get(r.user_id, {}).get("email") if r.user_id else None,
                "action": r.action,
                "resource_type": r.resource_type,
                "resource_id": r.resource_id,
                "status": r.status,
                "metadata": r.metadata_json,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "total": int(total),
        "page": page,
        "page_size": page_size,
    }
