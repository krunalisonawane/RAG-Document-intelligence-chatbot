import re
import time
from dataclasses import dataclass
from typing import Dict, List, Optional, Set
from uuid import UUID

from rank_bm25 import BM25Okapi
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.models import Document, DocumentChunk, DocumentPermission, OrganizationMember
from app.rag.embeddings import EmbeddingProvider
from app.rag.vector_store import OrgFaissStore

_WORD_RE = re.compile(r"\w+", re.UNICODE)


@dataclass
class RetrievedChunk:
    chunk_id: UUID
    document_id: UUID
    document_name: str
    chunk_code: str
    content: str
    score: float
    vector_score: float
    lexical_score: float
    page_number: Optional[int]
    section: Optional[str]
    sheet_name: Optional[str]
    slide_number: Optional[int]
    category: str


def get_authorized_document_ids(
    db: Session,
    *,
    organization_id: UUID,
    user_id: UUID,
    role_id: Optional[UUID],
    is_admin: bool,
) -> Set[UUID]:
    """Return document IDs inside organization_id that the user is authorized to access."""
    docs = db.scalars(
        select(Document).where(
            Document.organization_id == organization_id,
            Document.status == "Completed",
        )
    ).all()

    if is_admin:
        return {d.id for d in docs}

    perm_rows = db.scalars(
        select(DocumentPermission).where(DocumentPermission.organization_id == organization_id)
    ).all()
    perms_by_doc: Dict[UUID, List[DocumentPermission]] = {}
    for p in perm_rows:
        perms_by_doc.setdefault(p.document_id, []).append(p)

    allowed: Set[UUID] = set()
    for doc in docs:
        if doc.access_policy == "org_wide":
            allowed.add(doc.id)
            continue
        if doc.uploaded_by == user_id:
            allowed.add(doc.id)
            continue
        doc_perms = perms_by_doc.get(doc.id, [])
        for p in doc_perms:
            if not p.can_view:
                continue
            if p.user_id == user_id or (role_id and p.role_id == role_id):
                allowed.add(doc.id)
                break
    return allowed


def retrieve_relevant_chunks(
    db: Session,
    *,
    organization_id: UUID,
    user_id: UUID,
    is_admin: bool,
    query: str,
    embedding_model: str,
    top_k: int = 5,
    similarity_threshold: float = 0.25,
    category_filter: Optional[str] = None,
) -> tuple[List[RetrievedChunk], float]:
    """Hybrid FAISS + BM25 retrieval strictly isolated to the active organization."""
    t0 = time.perf_counter()

    membership = db.scalar(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == organization_id,
            OrganizationMember.user_id == user_id,
            OrganizationMember.status == "Active",
        )
    )
    role_id = membership.role_id if membership else None

    allowed_doc_ids = get_authorized_document_ids(
        db,
        organization_id=organization_id,
        user_id=user_id,
        role_id=role_id,
        is_admin=is_admin,
    )
    if not allowed_doc_ids:
        return [], round(time.perf_counter() - t0, 4)

    stmt = (
        select(DocumentChunk)
        .join(Document, Document.id == DocumentChunk.document_id)
        .options(joinedload(DocumentChunk.document))
        .where(
            DocumentChunk.organization_id == organization_id,
            DocumentChunk.document_id.in_(allowed_doc_ids),
        )
    )
    if category_filter:
        stmt = stmt.where(Document.category == category_filter)

    all_chunks = db.scalars(stmt).all()
    if not all_chunks:
        return [], round(time.perf_counter() - t0, 4)

    chunk_by_id = {str(c.id): c for c in all_chunks}

    # 1. Dense vector search (FAISS)
    provider = EmbeddingProvider(model_name=embedding_model)
    provider_name = provider.active_provider_name()
    q_vec = provider.embed_query(query)
    faiss_hits = OrgFaissStore.search(
        organization_id,
        q_vec,
        provider=provider_name,
        top_k=max(top_k * 4, 20),
    )
    vec_scores: Dict[str, float] = {}
    for cid, score in faiss_hits:
        if cid in chunk_by_id:
            vec_scores[cid] = max(0.0, min(1.0, (score + 1.0) / 2.0 if score < 0 else score))

    # 2. Lexical search (BM25 + small-corpus term overlap fallback)
    q_tokens = [t for t in _WORD_RE.findall(query.lower()) if len(t) > 1]
    lex_scores: Dict[str, float] = {}
    if q_tokens:
        corpus_tokens = [_WORD_RE.findall(c.content.lower()) or ["_"] for c in all_chunks]
        bm25 = BM25Okapi(corpus_tokens)
        raw_bm25 = bm25.get_scores(q_tokens)
        max_bm25 = float(max(raw_bm25)) if len(raw_bm25) else 0.0
        if max_bm25 > 0:
            for chunk, raw_s in zip(all_chunks, raw_bm25):
                if raw_s > 0:
                    lex_scores[str(chunk.id)] = float(raw_s) / max_bm25
        else:
            q_set = set(q_tokens)
            for chunk, doc_toks in zip(all_chunks, corpus_tokens):
                overlap = len(q_set & set(doc_toks))
                if overlap > 0:
                    lex_scores[str(chunk.id)] = min(1.0, overlap / max(1, len(q_set)))

    # 3. Hybrid score fusion + threshold filter
    candidate_ids = set(vec_scores.keys()) | set(lex_scores.keys())
    ranked: List[RetrievedChunk] = []
    for cid in candidate_ids:
        c = chunk_by_id[cid]
        v_s = vec_scores.get(cid, 0.0)
        l_s = lex_scores.get(cid, 0.0)
        combined = 0.72 * v_s + 0.28 * l_s if vec_scores else l_s
        if combined < similarity_threshold and v_s < similarity_threshold and l_s < 0.35:
            continue
        ranked.append(
            RetrievedChunk(
                chunk_id=c.id,
                document_id=c.document_id,
                document_name=c.document.filename,
                chunk_code=c.chunk_code,
                content=c.content,
                score=round(combined, 4),
                vector_score=round(v_s, 4),
                lexical_score=round(l_s, 4),
                page_number=c.page_number,
                section=c.section,
                sheet_name=c.sheet_name,
                slide_number=c.slide_number,
                category=c.document.category,
            )
        )

    ranked.sort(key=lambda r: r.score, reverse=True)
    elapsed = round(time.perf_counter() - t0, 4)
    return ranked[:top_k], elapsed
