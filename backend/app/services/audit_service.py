from typing import Any, Dict, Optional
from uuid import UUID

from sqlalchemy.orm import Session

from app.models import AuditLog, Notification


def record_audit_log(
    db: Session,
    *,
    action: str,
    resource_type: str,
    resource_id: Optional[str] = None,
    organization_id: Optional[UUID] = None,
    user_id: Optional[UUID] = None,
    status: str = "success",
    metadata: Optional[Dict[str, Any]] = None,
    commit: bool = False,
) -> AuditLog:
    """Create an immutable audit log entry."""
    entry = AuditLog(
        organization_id=organization_id,
        user_id=user_id,
        action=action,
        resource_type=resource_type,
        resource_id=resource_id,
        status=status,
        metadata_json=metadata or {},
    )
    db.add(entry)
    if commit:
        db.commit()
    return entry


def create_notification(
    db: Session,
    *,
    organization_id: UUID,
    title: str,
    detail: str,
    category: str = "info",
    user_id: Optional[UUID] = None,
    commit: bool = False,
) -> Notification:
    """Record a workspace notification visible to organization users."""
    notice = Notification(
        organization_id=organization_id,
        user_id=user_id,
        title=title,
        detail=detail,
        category=category,
    )
    db.add(notice)
    if commit:
        db.commit()
    return notice
