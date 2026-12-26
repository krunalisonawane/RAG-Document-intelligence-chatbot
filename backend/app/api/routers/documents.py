from pathlib import Path
from typing import List, Optional
from uuid import UUID, uuid4

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.core.exceptions import AppError, ConflictError, ForbiddenError, NotFoundError, PayloadTooLargeError
from app.models import Document, DocumentChunk, DocumentPermission, OrganizationMember
from app.rag.retriever import get_authorized_document_ids
from app.schemas.common import MessageResponse, PaginatedResponse
from app.schemas.document import (
    DocumentChunkResponse,
    DocumentPermissionsUpdateRequest,
    DocumentResponse,
    DocumentUpdateRequest,
)
from app.services.audit_service import create_notification, record_audit_log
from app.services.document_service import (
    delete_document_completely,
    format_file_size,
    process_document_pipeline,
    rebuild_organization_index,
)
from app.services.storage_service import (
    ALLOWED_EXTENSIONS,
    check_org_storage_quota,
    compute_sha256,
    delete_stored_file,
    sanitize_filename,
    save_org_document_bytes,
)

router = APIRouter(prefix="/documents", tags=["Documents"])
settings = get_settings()


def _to_doc_response(doc: Document, include_preview: bool = False) -> DocumentResponse:
    preview = None
    if include_preview and doc.extracted_text:
        preview = doc.extracted_text[:2000]
    return DocumentResponse(
        id=doc.id,
        organization_id=doc.organization_id,
        uploaded_by=doc.uploaded_by,
        filename=doc.filename,
        mime_type=doc.mime_type,
        file_ext=doc.file_ext,
        file_size_bytes=doc.file_size_bytes,
        file_size_display=format_file_size(doc.file_size_bytes),
        sha256_hash=doc.sha256_hash,
        category=doc.category,
        description=doc.description,
        status=doc.status,
        error_message=doc.error_message,
        page_count=doc.page_count,
        chunk_count=doc.chunk_count,
        access_policy=doc.access_policy,
        version=doc.version,
        preview_text=preview,
        created_at=doc.created_at,
        updated_at=doc.updated_at,
    )


def _is_doc_admin(ctx: OrgContext) -> bool:
    return ctx.user.is_super_admin or ctx.role_name in {"org_admin", "super_admin"}


def _ensure_doc_access(db: Session, ctx: OrgContext, doc: Document) -> None:
    if doc.organization_id != ctx.organization.id:
        raise ForbiddenError("Cross-organization document access is forbidden.")
    if _is_doc_admin(ctx) or doc.access_policy == "org_wide" or doc.uploaded_by == ctx.user.id:
        return
    role_id = ctx.membership.role_id if ctx.membership else None
    perm = db.scalar(
        select(DocumentPermission).where(
            DocumentPermission.document_id == doc.id,
            DocumentPermission.organization_id == ctx.organization.id,
            DocumentPermission.can_view.is_(True),
            or_(
                DocumentPermission.user_id == ctx.user.id,
                DocumentPermission.role_id == role_id,
            ),
        )
    )
    if not perm:
        raise ForbiddenError("You do not have permission to access this restricted document.")


@router.get("", response_model=PaginatedResponse[DocumentResponse])
def list_documents(
    search: Optional[str] = None,
    category: Optional[str] = None,
    status_filter: Optional[str] = Query(default=None, alias="status"),
    days: Optional[int] = None,
    sort: str = "newest",
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> PaginatedResponse[DocumentResponse]:
    stmt = select(Document).where(Document.organization_id == ctx.organization.id)

    if not _is_doc_admin(ctx):
        role_id = ctx.membership.role_id if ctx.membership else None
        permitted_ids = db.scalars(
            select(DocumentPermission.document_id).where(
                DocumentPermission.organization_id == ctx.organization.id,
                DocumentPermission.can_view.is_(True),
                or_(
                    DocumentPermission.user_id == ctx.user.id,
                    DocumentPermission.role_id == role_id,
                ),
            )
        ).all()
        stmt = stmt.where(
            or_(
                Document.access_policy == "org_wide",
                Document.uploaded_by == ctx.user.id,
                Document.id.in_(permitted_ids) if permitted_ids else False,
            )
        )

    if search:
        term = f"%{search.strip()}%"
        stmt = stmt.where(or_(Document.filename.ilike(term), Document.description.ilike(term)))
    if category and category != "All categories":
        stmt = stmt.where(Document.category == category)
    if status_filter and status_filter != "All statuses":
        if status_filter == "Indexed":
            stmt = stmt.where(Document.status == "Completed")
        elif status_filter == "Processing":
            stmt = stmt.where(
                Document.status.in_(
                    ["Uploaded", "Processing", "Extracting text", "Chunking", "Generating embeddings", "Indexing"]
                )
            )
        else:
            stmt = stmt.where(Document.status == status_filter)
    if days and days > 0:
        from datetime import datetime, timedelta, timezone

        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        stmt = stmt.where(Document.created_at >= cutoff)

    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    order_col = Document.created_at.asc() if sort == "oldest" else Document.created_at.desc()
    rows = db.scalars(stmt.order_by(order_col).offset((page - 1) * page_size).limit(page_size)).all()

    return PaginatedResponse(
        items=[_to_doc_response(d) for d in rows],
        total=int(total),
        page=page,
        page_size=page_size,
    )


@router.post("/upload", response_model=List[DocumentResponse], status_code=status.HTTP_201_CREATED)
async def upload_documents(
    background_tasks: BackgroundTasks,
    files: List[UploadFile] = File(...),
    category: str = Form(default="General"),
    description: str = Form(default=""),
    access_policy: str = Form(default="org_wide"),
    ctx: OrgContext = Depends(require_permission("documents:upload")),
    db: Session = Depends(get_db),
) -> List[DocumentResponse]:
    if not files:
        raise AppError("At least one file is required.", status_code=400)
    if access_policy not in {"org_wide", "restricted"}:
        raise AppError("Invalid access_policy value.", status_code=400)

    created_docs: List[Document] = []
    for upload_file in files:
        safe_name = sanitize_filename(upload_file.filename or "document")
        ext = Path(safe_name).suffix.lower()
        if ext not in ALLOWED_EXTENSIONS:
            raise AppError(
                f"Unsupported file type '{ext}' for '{safe_name}'.",
                status_code=400,
                code="unsupported_file_type",
            )

        content = await upload_file.read()
        size_bytes = len(content)
        if size_bytes == 0:
            raise AppError(f"File '{safe_name}' is empty.", status_code=400)
        if size_bytes > settings.max_file_size_bytes:
            raise PayloadTooLargeError(
                f"File '{safe_name}' exceeds the {settings.MAX_FILE_SIZE_MB} MB limit."
            )

        check_org_storage_quota(ctx.organization.id, size_bytes)
        file_hash = compute_sha256(content)
        duplicate = db.scalar(
            select(Document).where(
                Document.organization_id == ctx.organization.id,
                Document.sha256_hash == file_hash,
            )
        )
        if duplicate:
            raise ConflictError(
                f"Duplicate file detected: '{safe_name}' matches existing document '{duplicate.filename}'."
            )

        doc_id = uuid4()
        stored_path = save_org_document_bytes(ctx.organization.id, doc_id, safe_name, content)
        doc = Document(
            id=doc_id,
            organization_id=ctx.organization.id,
            uploaded_by=ctx.user.id,
            filename=safe_name,
            storage_path=str(stored_path),
            mime_type=upload_file.content_type or "application/octet-stream",
            file_ext=ext,
            file_size_bytes=size_bytes,
            sha256_hash=file_hash,
            category=category.strip() or "General",
            description=description.strip(),
            status="Uploaded",
            access_policy=access_policy,
        )
        db.add(doc)
        created_docs.append(doc)

    db.flush()
    for doc in created_docs:
        create_notification(
            db,
            organization_id=ctx.organization.id,
            title="New document uploaded",
            detail=doc.filename,
            category="purple",
        )
        record_audit_log(
            db,
            action="document.uploaded",
            resource_type="document",
            resource_id=str(doc.id),
            organization_id=ctx.organization.id,
            user_id=ctx.user.id,
            metadata={"filename": doc.filename, "size_bytes": doc.file_size_bytes},
        )
    db.commit()

    for doc in created_docs:
        db.refresh(doc)
        background_tasks.add_task(process_document_pipeline, doc.id)

    return [_to_doc_response(doc) for doc in created_docs]


@router.get("/{document_id}", response_model=DocumentResponse)
def get_document(
    document_id: UUID,
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> DocumentResponse:
    doc = db.scalar(select(Document).where(Document.id == document_id))
    if not doc:
        raise NotFoundError("Document not found.")
    _ensure_doc_access(db, ctx, doc)
    return _to_doc_response(doc, include_preview=True)


@router.get("/{document_id}/chunks", response_model=List[DocumentChunkResponse])
def get_document_chunks(
    document_id: UUID,
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
) -> List[DocumentChunkResponse]:
    doc = db.scalar(select(Document).where(Document.id == document_id))
    if not doc:
        raise NotFoundError("Document not found.")
    _ensure_doc_access(db, ctx, doc)
    chunks = db.scalars(
        select(DocumentChunk)
        .where(
            DocumentChunk.document_id == doc.id,
            DocumentChunk.organization_id == ctx.organization.id,
        )
        .order_by(DocumentChunk.chunk_index.asc())
    ).all()
    return [
        DocumentChunkResponse(
            id=c.id,
            document_id=doc.id,
            document_name=doc.filename,
            chunk_index=c.chunk_index,
            chunk_code=c.chunk_code,
            content=c.content,
            token_count=c.token_count,
            page_number=c.page_number,
            section=c.section,
            sheet_name=c.sheet_name,
            slide_number=c.slide_number,
            category=doc.category,
        )
        for c in chunks
    ]


@router.get("/{document_id}/download")
def download_document(
    document_id: UUID,
    ctx: OrgContext = Depends(require_permission("documents:view")),
    db: Session = Depends(get_db),
):
    doc = db.scalar(select(Document).where(Document.id == document_id))
    if not doc:
        raise NotFoundError("Document not found.")
    _ensure_doc_access(db, ctx, doc)
    p = Path(doc.storage_path)
    if not p.is_file():
        raise NotFoundError("Stored document file could not be located on disk.")
    return FileResponse(path=str(p), filename=doc.filename, media_type=doc.mime_type)


@router.patch("/{document_id}", response_model=DocumentResponse)
def update_document_metadata(
    document_id: UUID,
    payload: DocumentUpdateRequest,
    ctx: OrgContext = Depends(require_permission("documents:upload")),
    db: Session = Depends(get_db),
) -> DocumentResponse:
    doc = db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.organization_id == ctx.organization.id,
        )
    )
    if not doc:
        raise NotFoundError("Document not found.")
    if payload.category is not None:
        doc.category = payload.category.strip() or "General"
    if payload.description is not None:
        doc.description = payload.description.strip()
    if payload.access_policy is not None:
        doc.access_policy = payload.access_policy

    record_audit_log(
        db,
        action="document.updated",
        resource_type="document",
        resource_id=str(doc.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        commit=True,
    )
    db.refresh(doc)
    return _to_doc_response(doc, include_preview=True)


@router.put("/{document_id}/replace", response_model=DocumentResponse)
async def replace_document_file(
    document_id: UUID,
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    ctx: OrgContext = Depends(require_permission("documents:upload")),
    db: Session = Depends(get_db),
) -> DocumentResponse:
    doc = db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.organization_id == ctx.organization.id,
        )
    )
    if not doc:
        raise NotFoundError("Document not found.")

    safe_name = sanitize_filename(file.filename or doc.filename)
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise AppError(f"Unsupported file type '{ext}'.", status_code=400)

    content = await file.read()
    if not content:
        raise AppError("Replacement file is empty.", status_code=400)
    if len(content) > settings.max_file_size_bytes:
        raise PayloadTooLargeError(f"File exceeds {settings.MAX_FILE_SIZE_MB} MB limit.")

    file_hash = compute_sha256(content)
    dup = db.scalar(
        select(Document).where(
            Document.organization_id == ctx.organization.id,
            Document.sha256_hash == file_hash,
            Document.id != doc.id,
        )
    )
    if dup:
        raise ConflictError(f"File matches another existing document '{dup.filename}'.")

    old_path = doc.storage_path
    new_path = save_org_document_bytes(ctx.organization.id, doc.id, safe_name, content)
    if old_path != str(new_path):
        delete_stored_file(old_path)

    doc.filename = safe_name
    doc.storage_path = str(new_path)
    doc.mime_type = file.content_type or "application/octet-stream"
    doc.file_ext = ext
    doc.file_size_bytes = len(content)
    doc.sha256_hash = file_hash
    doc.version += 1
    doc.status = "Uploaded"
    doc.error_message = None

    record_audit_log(
        db,
        action="document.replaced",
        resource_type="document",
        resource_id=str(doc.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"filename": safe_name, "version": doc.version},
        commit=True,
    )
    db.refresh(doc)
    background_tasks.add_task(process_document_pipeline, doc.id)
    return _to_doc_response(doc)


@router.post("/{document_id}/reprocess", response_model=DocumentResponse)
def reprocess_document(
    document_id: UUID,
    background_tasks: BackgroundTasks,
    ctx: OrgContext = Depends(require_permission("documents:upload")),
    db: Session = Depends(get_db),
) -> DocumentResponse:
    doc = db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.organization_id == ctx.organization.id,
        )
    )
    if not doc:
        raise NotFoundError("Document not found.")
    doc.status = "Uploaded"
    doc.error_message = None
    record_audit_log(
        db,
        action="document.reprocess_requested",
        resource_type="document",
        resource_id=str(doc.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        commit=True,
    )
    db.refresh(doc)
    background_tasks.add_task(process_document_pipeline, doc.id)
    return _to_doc_response(doc)


@router.post("/rebuild-index", response_model=MessageResponse)
def rebuild_index(
    ctx: OrgContext = Depends(require_permission("documents:delete")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    count = rebuild_organization_index(db, ctx.organization.id)
    record_audit_log(
        db,
        action="index.rebuilt",
        resource_type="faiss_index",
        resource_id=str(ctx.organization.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"chunks_indexed": count},
        commit=True,
    )
    return MessageResponse(message=f"Organization index rebuilt cleanly with {count} chunks.")


@router.put("/{document_id}/permissions", response_model=DocumentResponse)
def set_document_permissions(
    document_id: UUID,
    payload: DocumentPermissionsUpdateRequest,
    ctx: OrgContext = Depends(require_permission("documents:permissions")),
    db: Session = Depends(get_db),
) -> DocumentResponse:
    doc = db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.organization_id == ctx.organization.id,
        )
    )
    if not doc:
        raise NotFoundError("Document not found.")

    doc.access_policy = payload.access_policy
    existing = db.scalars(
        select(DocumentPermission).where(DocumentPermission.document_id == doc.id)
    ).all()
    for row in existing:
        db.delete(row)
    db.flush()

    for item in payload.permissions:
        if not item.user_id and not item.role_id:
            continue
        db.add(
            DocumentPermission(
                document_id=doc.id,
                organization_id=ctx.organization.id,
                user_id=item.user_id,
                role_id=item.role_id,
                can_view=item.can_view,
                can_edit=item.can_edit,
                can_delete=item.can_delete,
            )
        )

    record_audit_log(
        db,
        action="document.permissions_updated",
        resource_type="document",
        resource_id=str(doc.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"access_policy": payload.access_policy, "rules_count": len(payload.permissions)},
        commit=True,
    )
    db.refresh(doc)
    return _to_doc_response(doc, include_preview=True)


@router.delete("/{document_id}", response_model=MessageResponse)
def delete_document(
    document_id: UUID,
    ctx: OrgContext = Depends(require_permission("documents:delete")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    doc = db.scalar(
        select(Document).where(
            Document.id == document_id,
            Document.organization_id == ctx.organization.id,
        )
    )
    if not doc:
        raise NotFoundError("Document not found.")
    filename = doc.filename
    delete_document_completely(db, doc)
    record_audit_log(
        db,
        action="document.deleted",
        resource_type="document",
        resource_id=str(document_id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"filename": filename},
        commit=True,
    )
    return MessageResponse(message=f"Document '{filename}' deleted and removed from index.")
