from datetime import datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel, Field


class DocumentPermissionItem(BaseModel):
    user_id: Optional[UUID] = None
    role_id: Optional[UUID] = None
    can_view: bool = True
    can_edit: bool = False
    can_delete: bool = False


class DocumentPermissionsUpdateRequest(BaseModel):
    access_policy: str = Field(pattern="^(org_wide|restricted)$")
    permissions: List[DocumentPermissionItem] = []


class DocumentUpdateRequest(BaseModel):
    category: Optional[str] = Field(default=None, max_length=80)
    description: Optional[str] = Field(default=None, max_length=1000)
    access_policy: Optional[str] = Field(default=None, pattern="^(org_wide|restricted)$")


class DocumentResponse(BaseModel):
    id: UUID
    organization_id: UUID
    uploaded_by: Optional[UUID] = None
    filename: str
    mime_type: str
    file_ext: str
    file_size_bytes: int
    file_size_display: str
    sha256_hash: str
    category: str
    description: str
    status: str
    error_message: Optional[str] = None
    page_count: int
    chunk_count: int
    access_policy: str
    version: int
    preview_text: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class DocumentChunkResponse(BaseModel):
    id: UUID
    document_id: UUID
    document_name: str
    chunk_index: int
    chunk_code: str
    content: str
    token_count: int
    page_number: Optional[int] = None
    section: Optional[str] = None
    sheet_name: Optional[str] = None
    slide_number: Optional[int] = None
    category: str
