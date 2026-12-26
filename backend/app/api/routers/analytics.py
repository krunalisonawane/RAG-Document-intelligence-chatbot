from collections import Counter
from datetime import datetime, timedelta, timezone
from typing import Dict

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.models import (
    Conversation,
    ConversationMessage,
    Document,
    Notification,
    OrganizationMember,
)
from app.schemas.common import MessageResponse

router = APIRouter(prefix="/analytics", tags=["Analytics & Dashboard"])


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


@router.get("/overview")
def get_analytics_overview(
    days: int = Query(default=30, ge=1, le=365),
    ctx: OrgContext = Depends(require_permission("analytics:view")),
    db: Session = Depends(get_db),
) -> dict:
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(days=days)
    prev_cutoff = now - timedelta(days=days * 2)

    docs = db.scalars(
        select(Document).where(Document.organization_id == ctx.organization.id)
    ).all()
    total_docs = len(docs)
    indexed_docs = sum(1 for d in docs if d.status == "Completed")
    failed_docs = sum(1 for d in docs if d.status == "Failed")
    processing_docs = total_docs - indexed_docs - failed_docs
    docs_this_month = sum(1 for d in docs if _as_utc(d.created_at) >= now - timedelta(days=30))

    msgs = db.scalars(
        select(ConversationMessage).where(
            ConversationMessage.organization_id == ctx.organization.id,
            ConversationMessage.created_at >= prev_cutoff,
        )
    ).all()

    current_msgs = [m for m in msgs if _as_utc(m.created_at) >= cutoff]
    prior_msgs = [m for m in msgs if _as_utc(m.created_at) < cutoff]

    total_queries = len(current_msgs)
    prior_queries = len(prior_msgs)
    query_growth_pct = (
        round(((total_queries / prior_queries) - 1) * 100, 1) if prior_queries > 0 else 0.0
    )

    verified_count = sum(1 for m in current_msgs if m.verdict == "Verified")
    needs_review_count = sum(1 for m in current_msgs if m.verdict == "Needs Review")
    rejected_count = sum(1 for m in current_msgs if m.verdict == "Rejected")

    # Verification pass rate is explicitly computed as verified / total guardrail-checked responses
    verification_rate = round((verified_count / total_queries) * 100, 1) if total_queries else 0.0

    avg_latency = (
        round(sum(m.latency_seconds for m in current_msgs) / total_queries, 2)
        if total_queries
        else 0.0
    )
    avg_retrieval = (
        round(sum(m.retrieval_seconds for m in current_msgs) / total_queries, 2)
        if total_queries
        else 0.0
    )

    active_user_ids = {m.user_id for m in current_msgs if m.user_id}

    # Build time-series buckets
    bucket_size = 1 if days <= 7 else (3 if days <= 30 else 9)
    num_buckets = max(1, (days + bucket_size - 1) // bucket_size)
    series = []
    for i in range(num_buckets):
        age_end = max(0, days - (i + 1) * bucket_size)
        age_start = days - 1 - i * bucket_size
        b_start = (now - timedelta(days=age_start)).replace(hour=0, minute=0, second=0, microsecond=0)
        b_end = (now - timedelta(days=age_end)).replace(hour=23, minute=59, second=59, microsecond=999999)
        count = sum(1 for m in current_msgs if b_start <= _as_utc(m.created_at) <= b_end)
        series.append({"date": b_end.strftime("%b %d"), "queries": count})

    # Most accessed (cited) documents
    doc_cite_counts: Counter[str] = Counter()
    for m in current_msgs:
        for cit in m.citations_json or []:
            name = cit.get("document_name")
            if name:
                doc_cite_counts[name] += 1
    most_accessed = [
        {"name": name, "value": count} for name, count in doc_cite_counts.most_common(6)
    ]

    # Queries by member department
    member_depts: Dict[str, str] = {}
    members = db.scalars(
        select(OrganizationMember).where(OrganizationMember.organization_id == ctx.organization.id)
    ).all()
    for mem in members:
        member_depts[str(mem.user_id)] = mem.department

    dept_counts: Counter[str] = Counter()
    for m in current_msgs:
        dept = member_depts.get(str(m.user_id), "General") if m.user_id else "General"
        dept_counts[dept] += 1
    by_department = [{"name": k, "value": v} for k, v in dept_counts.most_common()]

    recent_convs = db.scalars(
        select(Conversation)
        .where(Conversation.organization_id == ctx.organization.id)
        .order_by(Conversation.updated_at.desc())
        .limit(4)
    ).all()

    return {
        "days": days,
        "documents": {
            "total": total_docs,
            "indexed": indexed_docs,
            "processing": processing_docs,
            "failed": failed_docs,
            "added_last_30_days": docs_this_month,
        },
        "queries": {
            "total": total_queries,
            "growth_percent": query_growth_pct,
            "active_users": len(active_user_ids),
            "avg_latency_seconds": avg_latency,
            "avg_retrieval_seconds": avg_retrieval,
            "verification_rate_percent": verification_rate,
            "verification_method": "Verified guardrail outcomes / total AI responses",
        },
        "verdicts": [
            {"name": "Verified", "value": verified_count},
            {"name": "Needs Review", "value": needs_review_count},
            {"name": "Rejected", "value": rejected_count},
        ],
        "query_series": series,
        "most_accessed_documents": most_accessed,
        "queries_by_department": by_department,
        "recent_conversations": [
            {
                "id": str(c.id),
                "title": c.title,
                "updated_at": c.updated_at.isoformat(),
            }
            for c in recent_convs
        ],
    }


@router.get("/notifications")
def list_notifications(
    limit: int = Query(default=15, ge=1, le=50),
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> dict:
    rows = db.scalars(
        select(Notification)
        .where(Notification.organization_id == ctx.organization.id)
        .order_by(Notification.created_at.desc())
        .limit(limit)
    ).all()
    unread_count = sum(1 for r in rows if not r.is_read)
    return {
        "unread_count": unread_count,
        "items": [
            {
                "id": str(r.id),
                "title": r.title,
                "detail": r.detail,
                "category": r.category,
                "is_read": r.is_read,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
    }


@router.post("/notifications/read", response_model=MessageResponse)
def mark_notifications_read(
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    rows = db.scalars(
        select(Notification).where(
            Notification.organization_id == ctx.organization.id,
            Notification.is_read.is_(False),
        )
    ).all()
    for r in rows:
        r.is_read = True
    db.commit()
    return MessageResponse(message="Notifications marked as read.")
