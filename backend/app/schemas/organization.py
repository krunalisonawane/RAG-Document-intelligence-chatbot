from datetime import datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field


class OrganizationCreateRequest(BaseModel):
    organization_name: str = Field(min_length=2, max_length=120)
    description: str = Field(default="", max_length=1000)


class OrganizationReviewRequest(BaseModel):
    action: str = Field(pattern="^(approve|reject)$")
    review_note: Optional[str] = Field(default=None, max_length=500)


class OrganizationRequestResponse(BaseModel):
    id: UUID
    requested_by: UUID
    requester_name: Optional[str] = None
    requester_email: Optional[str] = None
    organization_name: str
    description: str
    status: str
    reviewed_by: Optional[UUID] = None
    review_note: Optional[str] = None
    organization_id: Optional[UUID] = None
    reviewed_at: Optional[datetime] = None
    created_at: datetime


class OrganizationResponse(BaseModel):
    id: UUID
    name: str
    slug: str
    description: str
    logo_data: Optional[str] = None
    status: str
    created_at: datetime
    member_count: int = 0
    document_count: int = 0


class OrganizationUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    description: Optional[str] = Field(default=None, max_length=1000)
    logo_data: Optional[str] = None


class OrganizationMemberResponse(BaseModel):
    id: UUID
    user_id: UUID
    full_name: str
    email: str
    department: str
    role_name: str
    role_display_name: str
    status: str
    joined_at: datetime


class MemberRoleUpdateRequest(BaseModel):
    role_name: str = Field(min_length=2, max_length=64)
    department: Optional[str] = Field(default=None, max_length=80)
    status: Optional[str] = Field(default=None, pattern="^(Active|Suspended)$")


class InvitationCreateRequest(BaseModel):
    email: EmailStr
    role_name: str = Field(default="member", max_length=64)
    department: str = Field(default="General", max_length=80)


class InvitationAcceptRequest(BaseModel):
    token: str = Field(min_length=16)
    full_name: Optional[str] = Field(default=None, min_length=2, max_length=120)
    password: Optional[str] = Field(default=None, min_length=8, max_length=128)


class InvitationResponse(BaseModel):
    id: UUID
    organization_id: UUID
    organization_name: Optional[str] = None
    email: str
    role_name: str
    role_display_name: str
    department: str
    status: str
    expires_at: datetime
    created_at: datetime
    invite_link: Optional[str] = None


class InvitationVerifyResponse(BaseModel):
    valid: bool
    email: str
    organization_name: str
    role_display_name: str
    department: str
    user_exists: bool
    expires_at: datetime
