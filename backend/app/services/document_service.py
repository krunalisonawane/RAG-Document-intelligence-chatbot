import logging
from pathlib import Path
from typing import List, Optional
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import SessionLocal
from app.models import Document, DocumentChunk, Organization, OrganizationSettings, User
from app.rag.chunker import chunk_segments
from app.rag.embeddings import EmbeddingProvider
from app.rag.vector_store import OrgFaissStore
from app.services.audit_service import create_notification, record_audit_log
from app.services.email_service import email_service
from app.services.parsing_service import parse_document
from app.services.storage_service import delete_stored_file

logger = logging.getLogger(__name__)


def format_file_size(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    if size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.0f} KB"
    return f"{size_bytes / (1024 * 1024):.2f} MB"


def _set_doc_status(db: Session, doc: Document, status: str, error: Optional[str] = None) -> None:
    doc.status = status
    doc.error_message = error
    db.commit()


def _remove_doc_chunks_and_vectors(db: Session, doc: Document) -> None:
    existing_chunks = db.scalars(
        select(DocumentChunk).where(
            DocumentChunk.document_id == doc.id,
            DocumentChunk.organization_id == doc.organization_id,
        )
    ).all()
    vector_ids = [c.faiss_vector_id for c in existing_chunks if c.faiss_vector_id is not None]
    if vector_ids:
        OrgFaissStore.remove_vectors(doc.organization_id, vector_ids)
    for chunk in existing_chunks:
        db.delete(chunk)
    db.flush()


def process_document_pipeline(document_id: UUID) -> None:
    """Background document ingestion: parse -> chunk -> embed -> FAISS index -> persist."""
    db = SessionLocal()
    try:
        doc = db.scalar(select(Document).where(Document.id == document_id))
        if not doc:
            return

        org = db.scalar(select(Organization).where(Organization.id == doc.organization_id))
        org_settings = db.scalar(
            select(OrganizationSettings).where(OrganizationSettings.organization_id == doc.organization_id)
        )
        embedding_model = org_settings.embedding_model if org_settings else None

        _set_doc_status(db, doc, "Processing")
        _remove_doc_chunks_and_vectors(db, doc)

        # 1. Extract text
        _set_doc_status(db, doc, "Extracting text")
        parsed = parse_document(Path(doc.storage_path), doc.file_ext)
        if not parsed.full_text.strip():
            raise ValueError("No readable text could be extracted from this document.")

        doc.extracted_text = parsed.full_text
        doc.page_count = parsed.page_count
        db.commit()

        # 2. Chunking
        _set_doc_status(db, doc, "Chunking")
        text_chunks = chunk_segments(parsed.segments)
        if not text_chunks:
            raise ValueError("Document produced zero indexable text chunks.")

        db_chunks: List[DocumentChunk] = []
        for tc in text_chunks:
            chunk_row = DocumentChunk(
                document_id=doc.id,
                organization_id=doc.organization_id,
                chunk_index=tc.chunk_index,
                chunk_code=tc.chunk_code,
                content=tc.content,
                token_count=tc.token_count,
                page_number=tc.page_number,
                section=tc.section,
                sheet_name=tc.sheet_name,
                slide_number=tc.slide_number,
                metadata_json={
                    "filename": doc.filename,
                    "file_type": doc.file_ext,
                    "category": doc.category,
                    "ocr_used": parsed.ocr_used,
                },
            )
            db.add(chunk_row)
            db_chunks.append(chunk_row)
        db.flush()

        # 3. Embeddings
        _set_doc_status(db, doc, "Generating embeddings")
        provider = EmbeddingProvider(model_name=embedding_model)
        provider_name = provider.active_provider_name()
        vectors = provider.embed_documents([c.content for c in db_chunks])

        # 4. FAISS Indexing
        _set_doc_status(db, doc, "Indexing")
        assigned_ids = OrgFaissStore.add_vectors(
            doc.organization_id,
            [c.id for c in db_chunks],
            vectors,
            provider=provider_name,
        )
        for chunk_row, vid in zip(db_chunks, assigned_ids):
            chunk_row.faiss_vector_id = vid

        doc.chunk_count = len(db_chunks)
        doc.status = "Completed"
        doc.error_message = None
        create_notification(
            db,
            organization_id=doc.organization_id,
            title="Document indexing completed",
            detail=doc.filename,
            category="green",
        )
        record_audit_log(
            db,
            action="document.indexed",
            resource_type="document",
            resource_id=str(doc.id),
            organization_id=doc.organization_id,
            user_id=doc.uploaded_by,
            metadata={"filename": doc.filename, "chunks": doc.chunk_count, "pages": doc.page_count},
        )
        db.commit()

        # Optional email notification if uploader exists and SMTP configured
        if doc.uploaded_by and org:
            notif_prefs = (org_settings.notification_prefs_json if org_settings else {}) or {}
            if notif_prefs.get("indexing_complete", True):
                uploader = db.scalar(select(User).where(User.id == doc.uploaded_by))
                if uploader:
                    email_service.send_document_notification(
                        to_email=uploader.email,
                        organization_name=org.name,
                        filename=doc.filename,
                        status="Completed",
                        detail=f"Extracted {doc.page_count} page(s) into {doc.chunk_count} searchable chunks.",
                    )

    except Exception as exc:
        logger.exception("Document processing failed for %s: %s", document_id, exc)
        db.rollback()
        doc = db.scalar(select(Document).where(Document.id == document_id))
        if doc:
            doc.status = "Failed"
            doc.error_message = str(exc)[:1000]
            doc.chunk_count = 0
            create_notification(
                db,
                organization_id=doc.organization_id,
                title="Document processing failed",
                detail=f"{doc.filename}: {str(exc)[:160]}",
                category="red",
            )
            record_audit_log(
                db,
                action="document.processing_failed",
                resource_type="document",
                resource_id=str(doc.id),
                organization_id=doc.organization_id,
                user_id=doc.uploaded_by,
                status="failed",
                metadata={"error": str(exc)[:500]},
            )
            db.commit()
    finally:
        db.close()


def rebuild_organization_index(db: Session, organization_id: UUID) -> int:
    """Rebuild an entire organization's FAISS index cleanly from PostgreSQL chunks."""
    org_settings = db.scalar(
        select(OrganizationSettings).where(OrganizationSettings.organization_id == organization_id)
    )
    embedding_model = org_settings.embedding_model if org_settings else None
    provider = EmbeddingProvider(model_name=embedding_model)
    provider_name = provider.active_provider_name()

    OrgFaissStore.clear_org_index(organization_id)

    chunks = db.scalars(
        select(DocumentChunk)
        .join(Document, Document.id == DocumentChunk.document_id)
        .where(
            DocumentChunk.organization_id == organization_id,
            Document.status == "Completed",
        )
        .order_by(DocumentChunk.document_id, DocumentChunk.chunk_index)
    ).all()

    if not chunks:
        return 0

    vectors = provider.embed_documents([c.content for c in chunks])
    assigned_ids = OrgFaissStore.add_vectors(
        organization_id,
        [c.id for c in chunks],
        vectors,
        provider=provider_name,
    )
    for chunk_row, vid in zip(chunks, assigned_ids):
        chunk_row.faiss_vector_id = vid
    db.commit()
    return len(chunks)


def delete_document_completely(db: Session, doc: Document) -> None:
    """Synchronously remove vectors, chunks, DB record, and stored file."""
    _remove_doc_chunks_and_vectors(db, doc)
    storage_path = doc.storage_path
    db.delete(doc)
    db.flush()
    delete_stored_file(storage_path)
