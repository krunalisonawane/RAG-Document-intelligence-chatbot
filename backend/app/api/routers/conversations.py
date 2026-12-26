from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.api.routers.chat import _serialize_message, run_rag_turn
from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.core.exceptions import ForbiddenError, NotFoundError
from app.models import (
    Conversation,
    ConversationMessage,
    ConversationShare,
    MessageFeedback,
    User,
)
from app.schemas.chat import (
    ChatMessageResponse,
    ConversationDetailResponse,
    ConversationRenameRequest,
    ConversationShareRequest,
    ConversationSummaryResponse,
    FeedbackRequest,
)
from app.schemas.common import MessageResponse
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/conversations", tags=["Conversations"])


def _is_admin(ctx: OrgContext) -> bool:
    return ctx.user.is_super_admin or ctx.role_name in {"org_admin", "super_admin"}


def _get_accessible_conversation(db: Session, ctx: OrgContext, conversation_id: UUID) -> Conversation:
    conv = db.scalar(
        select(Conversation).where(
            Conversation.id == conversation_id,
            Conversation.organization_id == ctx.organization.id,
        )
    )
    if not conv:
        raise NotFoundError("Conversation not found.")
    if conv.user_id == ctx.user.id or _is_admin(ctx):
        return conv
    share = db.scalar(
        select(ConversationShare).where(
            ConversationShare.conversation_id == conv.id,
            ConversationShare.organization_id == ctx.organization.id,
            or_(
                ConversationShare.share_scope == "organization",
                ConversationShare.shared_with_user_id == ctx.user.id,
            ),
        )
    )
    if not share:
        raise ForbiddenError("You do not have permission to access this conversation.")
    return conv


@router.get("", response_model=List[ConversationSummaryResponse])
def list_conversations(
    search: Optional[str] = None,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> List[ConversationSummaryResponse]:
    shared_ids = db.scalars(
        select(ConversationShare.conversation_id).where(
            ConversationShare.organization_id == ctx.organization.id,
            or_(
                ConversationShare.share_scope == "organization",
                ConversationShare.shared_with_user_id == ctx.user.id,
            ),
        )
    ).all()

    stmt = select(Conversation).where(Conversation.organization_id == ctx.organization.id)
    if not _is_admin(ctx):
        stmt = stmt.where(
            or_(
                Conversation.user_id == ctx.user.id,
                Conversation.id.in_(shared_ids) if shared_ids else False,
            )
        )
    if search:
        stmt = stmt.where(Conversation.title.ilike(f"%{search.strip()}%"))

    convs = db.scalars(stmt.order_by(Conversation.updated_at.desc())).all()
    if not convs:
        return []

    user_ids = {c.user_id for c in convs}
    users_by_id = {u.id: u.full_name for u in db.scalars(select(User).where(User.id.in_(user_ids))).all()}
    shared_set = set(shared_ids)

    counts = dict(
        db.execute(
            select(ConversationMessage.conversation_id, func.count(ConversationMessage.id))
            .where(ConversationMessage.conversation_id.in_([c.id for c in convs]))
            .group_by(ConversationMessage.conversation_id)
        ).all()
    )

    return [
        ConversationSummaryResponse(
            id=c.id,
            organization_id=c.organization_id,
            user_id=c.user_id,
            user_name=users_by_id.get(c.user_id),
            title=c.title,
            message_count=int(counts.get(c.id, 0)),
            is_shared=c.id in shared_set,
            created_at=c.created_at,
            updated_at=c.updated_at,
        )
        for c in convs
    ]


@router.get("/{conversation_id}", response_model=ConversationDetailResponse)
def get_conversation(
    conversation_id: UUID,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> ConversationDetailResponse:
    conv = _get_accessible_conversation(db, ctx, conversation_id)
    msgs = db.scalars(
        select(ConversationMessage)
        .where(ConversationMessage.conversation_id == conv.id)
        .order_by(ConversationMessage.created_at.asc())
    ).all()

    votes = {}
    if msgs:
        fb_rows = db.scalars(
            select(MessageFeedback).where(
                MessageFeedback.message_id.in_([m.id for m in msgs]),
                MessageFeedback.user_id == ctx.user.id,
            )
        ).all()
        votes = {f.message_id: f.vote for f in fb_rows}

    owner = db.scalar(select(User).where(User.id == conv.user_id))
    is_shared = (
        db.scalar(select(ConversationShare.id).where(ConversationShare.conversation_id == conv.id)) is not None
    )

    return ConversationDetailResponse(
        id=conv.id,
        organization_id=conv.organization_id,
        user_id=conv.user_id,
        user_name=owner.full_name if owner else None,
        title=conv.title,
        message_count=len(msgs),
        is_shared=is_shared,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        messages=[_serialize_message(m, vote=votes.get(m.id)) for m in msgs],
    )


@router.patch("/{conversation_id}", response_model=ConversationSummaryResponse)
def rename_conversation(
    conversation_id: UUID,
    payload: ConversationRenameRequest,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> ConversationSummaryResponse:
    conv = _get_accessible_conversation(db, ctx, conversation_id)
    if conv.user_id != ctx.user.id and not _is_admin(ctx):
        raise ForbiddenError("Only the conversation owner or an admin can rename it.")
    conv.title = payload.title.strip()
    db.commit()
    db.refresh(conv)
    msg_count = db.scalar(
        select(func.count(ConversationMessage.id)).where(ConversationMessage.conversation_id == conv.id)
    ) or 0
    return ConversationSummaryResponse(
        id=conv.id,
        organization_id=conv.organization_id,
        user_id=conv.user_id,
        title=conv.title,
        message_count=int(msg_count),
        is_shared=False,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
    )


@router.delete("/{conversation_id}", response_model=MessageResponse)
def delete_conversation(
    conversation_id: UUID,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    conv = _get_accessible_conversation(db, ctx, conversation_id)
    if conv.user_id != ctx.user.id and not _is_admin(ctx):
        raise ForbiddenError("Only the conversation owner or an admin can delete it.")
    db.delete(conv)
    db.commit()
    return MessageResponse(message="Conversation deleted.")


@router.post("/{conversation_id}/share", response_model=MessageResponse, status_code=status.HTTP_201_CREATED)
def share_conversation(
    conversation_id: UUID,
    payload: ConversationShareRequest,
    ctx: OrgContext = Depends(require_permission("chat:share")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    conv = _get_accessible_conversation(db, ctx, conversation_id)
    share = ConversationShare(
        conversation_id=conv.id,
        organization_id=ctx.organization.id,
        shared_by=ctx.user.id,
        shared_with_user_id=payload.shared_with_user_id if payload.share_scope == "user" else None,
        share_scope=payload.share_scope,
    )
    db.add(share)
    record_audit_log(
        db,
        action="conversation.shared",
        resource_type="conversation",
        resource_id=str(conv.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"scope": payload.share_scope},
        commit=True,
    )
    return MessageResponse(message="Conversation shared successfully.")


@router.get("/{conversation_id}/export")
def export_conversation(
    conversation_id: UUID,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
):
    conv = _get_accessible_conversation(db, ctx, conversation_id)
    msgs = db.scalars(
        select(ConversationMessage)
        .where(ConversationMessage.conversation_id == conv.id)
        .order_by(ConversationMessage.created_at.asc())
    ).all()

    lines = [f"# {conv.title}\n"]
    for m in msgs:
        lines.append(f"## Question\n{m.question}\n")
        lines.append(f"## Answer ({m.verdict} · Evidence Score: {m.evidence_score}%)\n{m.answer_text}\n")
        if m.citations_json:
            lines.append("### Sources")
            for c in m.citations_json:
                loc = f"Page {c['page_number']}" if c.get("page_number") else (c.get("section") or "Excerpt")
                lines.append(f"- [{c.get('index', '?')}] {c.get('document_name')} · {loc} ({c.get('chunk_code')})")
        lines.append("")

    markdown_body = "\n".join(lines)
    return Response(
        content=markdown_body,
        media_type="text/markdown",
        headers={"Content-Disposition": f'attachment; filename="conversation-{conv.id}.md"'},
    )


@router.post("/messages/{message_id}/feedback", response_model=MessageResponse)
def submit_feedback(
    message_id: UUID,
    payload: FeedbackRequest,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    msg = db.scalar(
        select(ConversationMessage).where(
            ConversationMessage.id == message_id,
            ConversationMessage.organization_id == ctx.organization.id,
        )
    )
    if not msg:
        raise NotFoundError("Message not found.")

    existing = db.scalar(
        select(MessageFeedback).where(
            MessageFeedback.message_id == msg.id,
            MessageFeedback.user_id == ctx.user.id,
        )
    )
    if payload.vote == "clear":
        if existing:
            db.delete(existing)
            db.commit()
        return MessageResponse(message="Feedback cleared.")

    if existing:
        existing.vote = payload.vote
        existing.comment = payload.comment
    else:
        db.add(
            MessageFeedback(
                message_id=msg.id,
                organization_id=ctx.organization.id,
                user_id=ctx.user.id,
                vote=payload.vote,
                comment=payload.comment,
            )
        )
    db.commit()
    return MessageResponse(message="Feedback saved.")


@router.post("/messages/{message_id}/regenerate", response_model=ChatMessageResponse)
def regenerate_message(
    message_id: UUID,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> ChatMessageResponse:
    msg = db.scalar(
        select(ConversationMessage).where(
            ConversationMessage.id == message_id,
            ConversationMessage.organization_id == ctx.organization.id,
        )
    )
    if not msg:
        raise NotFoundError("Message not found.")
    return run_rag_turn(
        db,
        ctx=ctx,
        question=msg.question,
        conversation_id=msg.conversation_id,
    )
