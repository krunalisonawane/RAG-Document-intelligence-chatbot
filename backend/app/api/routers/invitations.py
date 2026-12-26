from datetime import datetime, timedelta, timezone
from typing import List
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.api.routers.auth import build_user_response
from app.core.config import get_settings
from app.core.database import get_db
from app.core.dependencies import OrgContext, require_permission
from app.core.exceptions import AppError, ConflictError, NotFoundError
from app.core.security import (
    create_access_token,
    generate_secure_token,
    hash_password,
    hash_token,
    validate_password_strength,
)
from app.models import Invitation, Organization, OrganizationMember, Role, User, UserSession
from app.schemas.auth import TokenResponse
from app.schemas.common import MessageResponse
from app.schemas.organization import (
    InvitationAcceptRequest,
    InvitationCreateRequest,
    InvitationResponse,
    InvitationVerifyResponse,
)
from app.services.audit_service import create_notification, record_audit_log
from app.services.email_service import email_service

router = APIRouter(prefix="/invitations", tags=["Invitations"])
settings = get_settings()


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


@router.get("", response_model=List[InvitationResponse])
def list_invitations(
    ctx: OrgContext = Depends(require_permission("users:manage")),
    db: Session = Depends(get_db),
) -> List[InvitationResponse]:
    rows = db.scalars(
        select(Invitation)
        .options(joinedload(Invitation.role), joinedload(Invitation.organization))
        .where(Invitation.organization_id == ctx.organization.id)
        .order_by(Invitation.created_at.desc())
    ).all()
    now = datetime.now(timezone.utc)
    result: List[InvitationResponse] = []
    for inv in rows:
        inv_status = inv.status
        if inv_status == "Pending" and _as_utc(inv.expires_at) <= now:
            inv_status = "Expired"
            inv.status = "Expired"
        result.append(
            InvitationResponse(
                id=inv.id,
                organization_id=inv.organization_id,
                organization_name=inv.organization.name if inv.organization else None,
                email=inv.email,
                role_name=inv.role.name if inv.role else "member",
                role_display_name=inv.role.display_name if inv.role else "Member",
                department=inv.department,
                status=inv_status,
                expires_at=inv.expires_at,
                created_at=inv.created_at,
            )
        )
    db.commit()
    return result


@router.post("", response_model=InvitationResponse, status_code=status.HTTP_201_CREATED)
def create_invitation(
    payload: InvitationCreateRequest,
    ctx: OrgContext = Depends(require_permission("users:manage")),
    db: Session = Depends(get_db),
) -> InvitationResponse:
    email = payload.email.strip().lower()
    role = db.scalar(select(Role).where(Role.name == payload.role_name))
    if not role or role.name == "super_admin":
        raise AppError("Invalid role for organization invitation.", status_code=400)

    existing_user = db.scalar(select(User).where(User.email == email))
    if existing_user:
        already_member = db.scalar(
            select(OrganizationMember).where(
                OrganizationMember.organization_id == ctx.organization.id,
                OrganizationMember.user_id == existing_user.id,
            )
        )
        if already_member:
            raise ConflictError("This user is already a member of the organization.")

    existing_pending = db.scalars(
        select(Invitation).where(
            Invitation.organization_id == ctx.organization.id,
            Invitation.email == email,
            Invitation.status == "Pending",
        )
    ).all()
    for old_inv in existing_pending:
        old_inv.status = "Revoked"

    raw_token = generate_secure_token(32)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=settings.INVITATION_TOKEN_EXPIRE_HOURS)
    inv = Invitation(
        organization_id=ctx.organization.id,
        email=email,
        role_id=role.id,
        department=payload.department.strip() or "General",
        invited_by=ctx.user.id,
        token_hash=hash_token(raw_token),
        status="Pending",
        expires_at=expires_at,
    )
    db.add(inv)
    db.flush()

    invite_url = f"{settings.FRONTEND_URL.rstrip('/')}/login?invite_token={raw_token}"
    email_service.send_invitation_email(
        to_email=email,
        organization_name=ctx.organization.name,
        role_name=role.display_name,
        invite_url=invite_url,
        inviter_name=ctx.user.full_name,
    )

    record_audit_log(
        db,
        action="invitation.created",
        resource_type="invitation",
        resource_id=str(inv.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"email": email, "role": role.name},
        commit=True,
    )
    db.refresh(inv)
    return InvitationResponse(
        id=inv.id,
        organization_id=inv.organization_id,
        organization_name=ctx.organization.name,
        email=inv.email,
        role_name=role.name,
        role_display_name=role.display_name,
        department=inv.department,
        status=inv.status,
        expires_at=inv.expires_at,
        created_at=inv.created_at,
        invite_link=invite_url,
    )


@router.get("/verify", response_model=InvitationVerifyResponse)
def verify_invitation(token: str, db: Session = Depends(get_db)) -> InvitationVerifyResponse:
    inv = db.scalar(
        select(Invitation)
        .options(joinedload(Invitation.organization), joinedload(Invitation.role))
        .where(Invitation.token_hash == hash_token(token.strip()))
    )
    if not inv or inv.status != "Pending":
        raise AppError("Invitation is invalid or no longer pending.", status_code=400, code="invalid_invite")
    if _as_utc(inv.expires_at) <= datetime.now(timezone.utc):
        inv.status = "Expired"
        db.commit()
        raise AppError("Invitation has expired.", status_code=400, code="expired_invite")

    user_exists = db.scalar(select(User).where(User.email == inv.email)) is not None
    return InvitationVerifyResponse(
        valid=True,
        email=inv.email,
        organization_name=inv.organization.name if inv.organization else "Organization",
        role_display_name=inv.role.display_name if inv.role else "Member",
        department=inv.department,
        user_exists=user_exists,
        expires_at=inv.expires_at,
    )


@router.post("/accept", response_model=TokenResponse)
def accept_invitation(payload: InvitationAcceptRequest, db: Session = Depends(get_db)) -> TokenResponse:
    inv = db.scalar(
        select(Invitation)
        .options(joinedload(Invitation.organization), joinedload(Invitation.role))
        .where(Invitation.token_hash == hash_token(payload.token.strip()))
    )
    if not inv or inv.status != "Pending":
        raise AppError("Invitation is invalid or already used.", status_code=400, code="invalid_invite")
    if _as_utc(inv.expires_at) <= datetime.now(timezone.utc):
        inv.status = "Expired"
        db.commit()
        raise AppError("Invitation has expired.", status_code=400, code="expired_invite")
    if not inv.organization or inv.organization.status != "active":
        raise AppError("Target organization is not active.", status_code=400)

    user = db.scalar(select(User).where(User.email == inv.email))
    if not user:
        if not payload.full_name or not payload.password:
            raise AppError(
                "Full name and password are required to complete registration.",
                status_code=422,
                code="registration_required",
            )
        pwd_err = validate_password_strength(payload.password)
        if pwd_err:
            raise AppError(pwd_err, status_code=422, code="weak_password")
        user = User(
            email=inv.email,
            full_name=payload.full_name.strip(),
            password_hash=hash_password(payload.password),
            is_super_admin=False,
            is_active=True,
        )
        db.add(user)
        db.flush()

    existing_member = db.scalar(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == inv.organization_id,
            OrganizationMember.user_id == user.id,
        )
    )
    if not existing_member:
        db.add(
            OrganizationMember(
                organization_id=inv.organization_id,
                user_id=user.id,
                role_id=inv.role_id,
                department=inv.department,
                status="Active",
            )
        )

    inv.status = "Accepted"
    inv.accepted_at = datetime.now(timezone.utc)

    create_notification(
        db,
        organization_id=inv.organization_id,
        title="New member joined",
        detail=f"{user.full_name} ({user.email}) joined {inv.organization.name}.",
        category="blue",
    )
    record_audit_log(
        db,
        action="invitation.accepted",
        resource_type="invitation",
        resource_id=str(inv.id),
        organization_id=inv.organization_id,
        user_id=user.id,
        metadata={"email": user.email},
    )

    token, jti, expires_at = create_access_token(
        subject=str(user.id),
        extra_claims={"email": user.email, "is_super_admin": user.is_super_admin},
    )
    db.add(UserSession(user_id=user.id, token_jti=jti, expires_at=expires_at))
    db.commit()
    return TokenResponse(
        access_token=token,
        expires_at=expires_at,
        user=build_user_response(db, user),
    )


@router.delete("/{invitation_id}", response_model=MessageResponse)
def revoke_invitation(
    invitation_id: UUID,
    ctx: OrgContext = Depends(require_permission("users:manage")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    inv = db.scalar(
        select(Invitation).where(
            Invitation.id == invitation_id,
            Invitation.organization_id == ctx.organization.id,
        )
    )
    if not inv:
        raise NotFoundError("Invitation not found.")
    inv.status = "Revoked"
    record_audit_log(
        db,
        action="invitation.revoked",
        resource_type="invitation",
        resource_id=str(inv.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        commit=True,
    )
    return MessageResponse(message="Invitation revoked.")
