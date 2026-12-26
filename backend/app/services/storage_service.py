import hashlib
import os
import re
from pathlib import Path
from uuid import UUID

from app.core.config import get_settings
from app.core.exceptions import AppError

settings = get_settings()

ALLOWED_EXTENSIONS = {
    ".pdf",
    ".docx",
    ".txt",
    ".csv",
    ".xlsx",
    ".pptx",
    ".html",
    ".htm",
    ".md",
    ".markdown",
    ".json",
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".tiff",
    ".bmp",
}


def sanitize_filename(filename: str) -> str:
    base = os.path.basename(filename or "document").strip()
    cleaned = re.sub(r"[^A-Za-z0-9._ -]+", "_", base)
    return cleaned[:200] or "document"


def compute_sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def get_org_storage_dir(organization_id: UUID) -> Path:
    org_dir = (settings.storage_path / str(organization_id)).resolve()
    if settings.storage_path not in org_dir.parents and org_dir != settings.storage_path:
        raise AppError("Unsafe storage path resolved.", status_code=400)
    org_dir.mkdir(parents=True, exist_ok=True)
    return org_dir


def check_org_storage_quota(organization_id: UUID, incoming_bytes: int) -> None:
    org_dir = get_org_storage_dir(organization_id)
    used_bytes = sum(f.stat().st_size for f in org_dir.rglob("*") if f.is_file())
    max_bytes = settings.MAX_ORG_STORAGE_MB * 1024 * 1024
    if used_bytes + incoming_bytes > max_bytes:
        raise AppError(
            f"Organization storage quota ({settings.MAX_ORG_STORAGE_MB} MB) exceeded.",
            status_code=507,
            code="storage_quota_exceeded",
        )


def save_org_document_bytes(
    organization_id: UUID,
    document_id: UUID,
    filename: str,
    content: bytes,
) -> Path:
    safe_name = sanitize_filename(filename)
    org_dir = get_org_storage_dir(organization_id)
    target = (org_dir / f"{document_id}_{safe_name}").resolve()
    if org_dir not in target.parents:
        raise AppError("Invalid storage target path.", status_code=400)
    target.write_bytes(content)
    return target


def delete_stored_file(storage_path: str) -> None:
    if not storage_path:
        return
    p = Path(storage_path).resolve()
    root = settings.storage_path.resolve()
    if root in p.parents and p.is_file():
        p.unlink(missing_ok=True)
