from typing import List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session, joinedload

from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.core.exceptions import ForbiddenError, NotFoundError
from app.models import (
    Conversation,
    ConversationMessage,
    Document,
    DocumentChunk,
    OrganizationSettings,
)
from app.rag.retriever import get_authorized_document_ids, retrieve_relevant_chunks

router = APIRouter(prefix="/sources", tags=["Source Explorer"])


def _is_admin(ctx: OrgContext) -> bool:
    return ctx.user.is_super_admin or ctx.role_name in {"org_admin", "super_admin"}


@router.get("/chunks")
def list_or_search_sources(
    q: Optional[str] = None,
    document_id: Optional[UUID] = None,
    page_number: Optional[int] = None,
    limit: int = Query(default=40, ge=1, le=200),
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> dict:
    is_admin = _is_admin(ctx)
    role_id = ctx.membership.role_id if ctx.membership else None
    allowed_ids = get_authorized_document_ids(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        role_id=role_id,
        is_admin=is_admin,
    )
    if not allowed_ids:
        return {"documents": [], "chunks": []}

    docs = db.scalars(
        select(Document)
        .where(Document.organization_id == ctx.organization.id, Document.id.in_(allowed_ids))
        .order_by(Document.created_at.desc())
    ).all()

    if q and q.strip() and not document_id:
        org_settings = db.scalar(
            select(OrganizationSettings).where(OrganizationSettings.organization_id == ctx.organization.id)
        )
        embedding_model = org_settings.embedding_model if org_settings else "gemini-embedding-001"
        hits, _ = retrieve_relevant_chunks(
            db,
            organization_id=ctx.organization.id,
            user_id=ctx.user.id,
            is_admin=is_admin,
            query=q.strip(),
            embedding_model=embedding_model,
            top_k=limit,
            similarity_threshold=0.05,
        )
        chunk_items = [
            {
                "id": str(h.chunk_id),
                "document_id": str(h.document_id),
                "document_name": h.document_name,
                "chunk_code": h.chunk_code,
                "content": h.content,
                "score": h.score,
                "page_number": h.page_number,
                "section": h.section,
                "sheet_name": h.sheet_name,
                "slide_number": h.slide_number,
                "category": h.category,
            }
            for h in hits
        ]
    else:
        stmt = (
            select(DocumentChunk)
            .options(joinedload(DocumentChunk.document))
            .where(
                DocumentChunk.organization_id == ctx.organization.id,
                DocumentChunk.document_id.in_(allowed_ids),
            )
        )
        if document_id:
            if document_id not in allowed_ids:
                raise ForbiddenError("Document is not accessible.")
            stmt = stmt.where(DocumentChunk.document_id == document_id)
        if page_number is not None:
            stmt = stmt.where(or_(DocumentChunk.page_number == page_number, DocumentChunk.slide_number == page_number))
        if q and q.strip():
            stmt = stmt.where(DocumentChunk.content.ilike(f"%{q.strip()}%"))

        rows = db.scalars(stmt.order_by(DocumentChunk.chunk_index.asc()).limit(limit)).all()
        chunk_items = [
            {
                "id": str(c.id),
                "document_id": str(c.document_id),
                "document_name": c.document.filename if c.document else "",
                "chunk_code": c.chunk_code,
                "content": c.content,
                "score": 1.0,
                "page_number": c.page_number,
                "section": c.section,
                "sheet_name": c.sheet_name,
                "slide_number": c.slide_number,
                "category": c.document.category if c.document else "General",
            }
            for c in rows
        ]

    return {
        "documents": [
            {
                "id": str(d.id),
                "filename": d.filename,
                "page_count": d.page_count,
                "chunk_count": d.chunk_count,
                "category": d.category,
                "file_ext": d.file_ext,
            }
            for d in docs
        ],
        "chunks": chunk_items,
    }


@router.get("/chunks/{chunk_id}")
def get_chunk_detail(
    chunk_id: UUID,
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> dict:
    chunk = db.scalar(
        select(DocumentChunk)
        .options(joinedload(DocumentChunk.document))
        .where(
            DocumentChunk.id == chunk_id,
            DocumentChunk.organization_id == ctx.organization.id,
        )
    )
    if not chunk or not chunk.document:
        raise NotFoundError("Source chunk not found.")

    role_id = ctx.membership.role_id if ctx.membership else None
    allowed = get_authorized_document_ids(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        role_id=role_id,
        is_admin=_is_admin(ctx),
    )
    if chunk.document_id not in allowed:
        raise ForbiddenError("You do not have permission to view this source.")

    # Neighboring chunks for context around the highlighted passage
    neighbors = db.scalars(
        select(DocumentChunk)
        .where(
            DocumentChunk.document_id == chunk.document_id,
            DocumentChunk.organization_id == ctx.organization.id,
            DocumentChunk.chunk_index >= max(0, chunk.chunk_index - 1),
            DocumentChunk.chunk_index <= chunk.chunk_index + 1,
        )
        .order_by(DocumentChunk.chunk_index.asc())
    ).all()

    # Related conversations in this organization citing this document
    recent_msgs = db.scalars(
        select(ConversationMessage)
        .where(ConversationMessage.organization_id == ctx.organization.id)
        .order_by(ConversationMessage.created_at.desc())
        .limit(200)
    ).all()
    conv_ids = set()
    for m in recent_msgs:
        for cit in m.citations_json or []:
            if cit.get("document_id") == str(chunk.document_id):
                conv_ids.add(m.conversation_id)
                break
    related_convs = (
        db.scalars(select(Conversation).where(Conversation.id.in_(conv_ids))).all()
        if conv_ids
        else []
    )

    return {
        "id": str(chunk.id),
        "document_id": str(chunk.document_id),
        "document_name": chunk.document.filename,
        "page_count": chunk.document.page_count,
        "chunk_index": chunk.chunk_index,
        "chunk_code": chunk.chunk_code,
        "content": chunk.content,
        "page_number": chunk.page_number,
        "section": chunk.section,
        "sheet_name": chunk.sheet_name,
        "slide_number": chunk.slide_number,
        "neighbors": [
            {"id": str(n.id), "chunk_code": n.chunk_code, "content": n.content, "is_target": n.id == chunk.id}
            for n in neighbors
        ],
        "related_conversations": [
            {"id": str(c.id), "title": c.title, "updated_at": c.updated_at.isoformat()}
            for c in related_convs
        ],
    }
