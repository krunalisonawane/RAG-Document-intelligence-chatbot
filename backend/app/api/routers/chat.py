import json
import time
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.core.exceptions import ForbiddenError, NotFoundError
from app.models import (
    Conversation,
    ConversationMessage,
    ConversationShare,
    OrganizationSettings,
)
from app.rag.generator import GeminiGenerator
from app.rag.prompts import FALLBACK_RESPONSE
from app.rag.retriever import RetrievedChunk, retrieve_relevant_chunks
from app.schemas.chat import ChatMessageResponse, ChatQueryRequest, CitationItem
from app.services.audit_service import create_notification
from app.services.guardrail_service import (
    GuardrailEvaluation,
    evaluate_post_generation,
    evaluate_pre_retrieval,
    log_guardrail_event,
)

router = APIRouter(prefix="/chat", tags=["AI Assistant"])
settings = get_settings()


def _is_org_admin(ctx: OrgContext) -> bool:
    return ctx.user.is_super_admin or ctx.role_name in {"org_admin", "super_admin"}


def _get_or_create_conversation(
    db: Session, ctx: OrgContext, conversation_id: Optional[UUID], question: str
) -> Conversation:
    if conversation_id:
        conv = db.scalar(
            select(Conversation).where(
                Conversation.id == conversation_id,
                Conversation.organization_id == ctx.organization.id,
            )
        )
        if not conv:
            raise NotFoundError("Conversation not found in this organization.")
        if conv.user_id != ctx.user.id:
            shared = db.scalar(
                select(ConversationShare).where(
                    ConversationShare.conversation_id == conv.id,
                    ConversationShare.organization_id == ctx.organization.id,
                )
            )
            if not shared and not _is_org_admin(ctx):
                raise ForbiddenError("You do not have access to this conversation.")
        return conv

    title = question.strip()[:80] or "New Conversation"
    conv = Conversation(
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        title=title,
    )
    db.add(conv)
    db.flush()
    return conv


def _build_citations(chunks: List[RetrievedChunk]) -> List[CitationItem]:
    items: List[CitationItem] = []
    for idx, c in enumerate(chunks, start=1):
        items.append(
            CitationItem(
                index=idx,
                document_id=c.document_id,
                document_name=c.document_name,
                chunk_id=c.chunk_id,
                chunk_code=c.chunk_code,
                page_number=c.page_number,
                section=c.section,
                sheet_name=c.sheet_name,
                slide_number=c.slide_number,
                score=c.score,
                supporting_text=c.content,
            )
        )
    return items


def _serialize_message(msg: ConversationMessage, vote: Optional[str] = None) -> ChatMessageResponse:
    citations = [CitationItem(**c) for c in (msg.citations_json or [])]
    return ChatMessageResponse(
        id=msg.id,
        conversation_id=msg.conversation_id,
        question=msg.question,
        answer_text=msg.answer_text,
        citations=citations,
        verdict=msg.verdict,
        evidence_score=msg.evidence_score,
        rejection_reason=msg.rejection_reason,
        latency_seconds=msg.latency_seconds,
        retrieval_seconds=msg.retrieval_seconds,
        model_name=msg.model_name,
        user_vote=vote,
        created_at=msg.created_at,
    )


def _persist_turn(
    db: Session,
    *,
    ctx: OrgContext,
    conv: Conversation,
    question: str,
    evaluation: GuardrailEvaluation,
    latency_seconds: float,
    retrieval_seconds: float,
    model_name: str,
) -> ConversationMessage:
    citations = _build_citations(evaluation.valid_citations)
    msg = ConversationMessage(
        conversation_id=conv.id,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        question=question,
        answer_text=evaluation.final_answer,
        citations_json=[c.model_dump(mode="json") for c in citations],
        verdict=evaluation.verdict,
        evidence_score=evaluation.evidence_score,
        rejection_reason=evaluation.rejection_reason,
        latency_seconds=round(latency_seconds, 3),
        retrieval_seconds=round(retrieval_seconds, 3),
        model_name=model_name,
    )
    db.add(msg)
    db.flush()

    log_guardrail_event(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        conversation_id=conv.id,
        message_id=msg.id,
        question=question,
        evaluation=evaluation,
    )

    if evaluation.verdict == "Rejected":
        create_notification(
            db,
            organization_id=ctx.organization.id,
            title="Unsupported response rejected",
            detail=question[:140],
            category="amber",
        )
    else:
        create_notification(
            db,
            organization_id=ctx.organization.id,
            title="AI query answered",
            detail=question[:140],
            category="blue",
        )
    db.commit()
    db.refresh(msg)
    return msg


def _load_org_rag_config(db: Session, organization_id: UUID) -> tuple[str, str, float, int, float, Dict[str, Any]]:
    org_settings = db.scalar(
        select(OrganizationSettings).where(OrganizationSettings.organization_id == organization_id)
    )
    if not org_settings:
        return (
            settings.GEMINI_MODEL,
            settings.GEMINI_EMBEDDING_MODEL,
            0.2,
            5,
            0.25,
            {
                "require_citations": True,
                "reject_unsupported_claims": True,
                "enforce_evidence_threshold": True,
                "display_fallback_on_insufficient": True,
                "prompt_injection_protection": True,
                "min_evidence_score": 55,
            },
        )
    return (
        org_settings.llm_model or settings.GEMINI_MODEL,
        org_settings.embedding_model or settings.GEMINI_EMBEDDING_MODEL,
        org_settings.temperature,
        org_settings.max_chunks,
        org_settings.similarity_threshold,
        org_settings.guardrail_policies_json or {},
    )


def run_rag_turn(
    db: Session,
    *,
    ctx: OrgContext,
    question: str,
    conversation_id: Optional[UUID] = None,
    category: Optional[str] = None,
    language: Optional[str] = None,
    generator: Optional[GeminiGenerator] = None,
) -> ChatMessageResponse:
    """Execute a complete synchronous RAG + Guardrail turn."""
    t_start = time.perf_counter()
    conv = _get_or_create_conversation(db, ctx, conversation_id, question)
    model_name, embedding_model, temperature, max_chunks, threshold, policies = _load_org_rag_config(
        db, ctx.organization.id
    )

    pre_block = evaluate_pre_retrieval(question=question, policies=policies)
    if pre_block is not None:
        msg = _persist_turn(
            db,
            ctx=ctx,
            conv=conv,
            question=question,
            evaluation=pre_block,
            latency_seconds=time.perf_counter() - t_start,
            retrieval_seconds=0.0,
            model_name=model_name,
        )
        return _serialize_message(msg)

    chunks, retrieval_seconds = retrieve_relevant_chunks(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        is_admin=_is_org_admin(ctx),
        query=question,
        embedding_model=embedding_model,
        top_k=max_chunks,
        similarity_threshold=threshold,
        category_filter=category,
    )

    if not chunks:
        evaluation = evaluate_post_generation(
            question=question,
            generated_answer=FALLBACK_RESPONSE,
            retrieved_chunks=[],
            policies=policies,
            similarity_threshold=threshold,
        )
        msg = _persist_turn(
            db,
            ctx=ctx,
            conv=conv,
            question=question,
            evaluation=evaluation,
            latency_seconds=time.perf_counter() - t_start,
            retrieval_seconds=retrieval_seconds,
            model_name=model_name,
        )
        return _serialize_message(msg)

    prev_msgs = db.scalars(
        select(ConversationMessage)
        .where(ConversationMessage.conversation_id == conv.id)
        .order_by(ConversationMessage.created_at.asc())
    ).all()
    history = [{"question": m.question, "answer_text": m.answer_text} for m in prev_msgs]

    gen = generator or GeminiGenerator(model_name=model_name, temperature=temperature)
    raw_answer = gen.generate(
        question=question,
        chunks=chunks,
        history=history,
        language_hint=language,
    )
    evaluation = evaluate_post_generation(
        question=question,
        generated_answer=raw_answer,
        retrieved_chunks=chunks,
        policies=policies,
        similarity_threshold=threshold,
    )
    msg = _persist_turn(
        db,
        ctx=ctx,
        conv=conv,
        question=question,
        evaluation=evaluation,
        latency_seconds=time.perf_counter() - t_start,
        retrieval_seconds=retrieval_seconds,
        model_name=model_name,
    )
    return _serialize_message(msg)


@router.post("/query", response_model=ChatMessageResponse, status_code=status.HTTP_201_CREATED)
def query_assistant(
    payload: ChatQueryRequest,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
) -> ChatMessageResponse:
    return run_rag_turn(
        db,
        ctx=ctx,
        question=payload.question.strip(),
        conversation_id=payload.conversation_id,
        category=payload.category,
        language=payload.language,
    )


@router.post("/stream")
def stream_assistant(
    payload: ChatQueryRequest,
    ctx: OrgContext = Depends(require_permission("chat:ask")),
    db: Session = Depends(get_db),
):
    """Stream AI Assistant answer via Server-Sent Events (SSE) with final guardrail verification."""
    question = payload.question.strip()
    t_start = time.perf_counter()
    conv = _get_or_create_conversation(db, ctx, payload.conversation_id, question)
    model_name, embedding_model, temperature, max_chunks, threshold, policies = _load_org_rag_config(
        db, ctx.organization.id
    )

    def _sse(event: str, data: dict) -> str:
        return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"

    def event_stream():
        try:
            yield _sse("meta", {"conversation_id": str(conv.id), "model": model_name})

            pre_block = evaluate_pre_retrieval(question=question, policies=policies)
            if pre_block is not None:
                msg = _persist_turn(
                    db,
                    ctx=ctx,
                    conv=conv,
                    question=question,
                    evaluation=pre_block,
                    latency_seconds=time.perf_counter() - t_start,
                    retrieval_seconds=0.0,
                    model_name=model_name,
                )
                yield _sse("token", {"text": pre_block.final_answer})
                yield _sse("done", _serialize_message(msg).model_dump(mode="json"))
                return

            chunks, retrieval_seconds = retrieve_relevant_chunks(
                db,
                organization_id=ctx.organization.id,
                user_id=ctx.user.id,
                is_admin=_is_org_admin(ctx),
                query=question,
                embedding_model=embedding_model,
                top_k=max_chunks,
                similarity_threshold=threshold,
                category_filter=payload.category,
            )

            if not chunks:
                evaluation = evaluate_post_generation(
                    question=question,
                    generated_answer=FALLBACK_RESPONSE,
                    retrieved_chunks=[],
                    policies=policies,
                    similarity_threshold=threshold,
                )
                msg = _persist_turn(
                    db,
                    ctx=ctx,
                    conv=conv,
                    question=question,
                    evaluation=evaluation,
                    latency_seconds=time.perf_counter() - t_start,
                    retrieval_seconds=retrieval_seconds,
                    model_name=model_name,
                )
                yield _sse("token", {"text": evaluation.final_answer})
                yield _sse("done", _serialize_message(msg).model_dump(mode="json"))
                return

            prev_msgs = db.scalars(
                select(ConversationMessage)
                .where(ConversationMessage.conversation_id == conv.id)
                .order_by(ConversationMessage.created_at.asc())
            ).all()
            history = [{"question": m.question, "answer_text": m.answer_text} for m in prev_msgs]

            gen = GeminiGenerator(model_name=model_name, temperature=temperature)
            collected: List[str] = []
            for tok in gen.stream(
                question=question,
                chunks=chunks,
                history=history,
                language_hint=payload.language,
            ):
                collected.append(tok)
                yield _sse("token", {"text": tok})

            raw_answer = "".join(collected).strip()
            evaluation = evaluate_post_generation(
                question=question,
                generated_answer=raw_answer,
                retrieved_chunks=chunks,
                policies=policies,
                similarity_threshold=threshold,
            )
            msg = _persist_turn(
                db,
                ctx=ctx,
                conv=conv,
                question=question,
                evaluation=evaluation,
                latency_seconds=time.perf_counter() - t_start,
                retrieval_seconds=retrieval_seconds,
                model_name=model_name,
            )
            yield _sse("done", _serialize_message(msg).model_dump(mode="json"))
        except Exception as exc:
            db.rollback()
            yield _sse("error", {"detail": str(exc)})

    return StreamingResponse(event_stream(), media_type="text/event-stream")
