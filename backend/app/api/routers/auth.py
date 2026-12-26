from datetime import datetime, timedelta, timezone
from typing import List
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.dependencies import AuthContext, get_current_auth, get_current_user
from app.core.exceptions import AppError, ConflictError, UnauthorizedError
from app.core.security import (
    create_access_token,
    generate_secure_token,
    hash_password,
    hash_token,
    validate_password_strength,
    verify_password,
)
from app.models import (
    OrganizationMember,
    PasswordResetToken,
    RolePermission,
    User,
    UserSession,
)
from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    MembershipSummary,
    PasswordResetConfirmRequest,
    PasswordResetRequest,
    RegisterRequest,
    TokenResponse,
    UserResponse,
)
from app.schemas.common import MessageResponse
from app.services.audit_service import record_audit_log
from app.services.email_service import email_service

router = APIRouter(prefix="/auth", tags=["Authentication"])
settings = get_settings()


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def build_user_response(db: Session, user: User) -> UserResponse:
    memberships = db.scalars(
        select(OrganizationMember)
        .options(joinedload(OrganizationMember.organization), joinedload(OrganizationMember.role))
        .where(OrganizationMember.user_id == user.id)
        .order_by(OrganizationMember.joined_at.asc())
    ).all()

    summaries: List[MembershipSummary] = []
    for m in memberships:
        if not m.organization or not m.role:
            continue
        rp_rows = db.scalars(
            select(RolePermission)
            .options(joinedload(RolePermission.permission))
            .where(RolePermission.role_id == m.role_id)
        ).all()
        summaries.append(
            MembershipSummary(
                organization_id=m.organization.id,
                organization_name=m.organization.name,
                organization_slug=m.organization.slug,
                organization_status=m.organization.status,
                role_name=m.role.name,
                role_display_name=m.role.display_name,
                department=m.department,
                status=m.status,
                permissions=sorted([rp.permission.code for rp in rp_rows if rp.permission]),
            )
        )

    return UserResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        is_super_admin=user.is_super_admin,
        is_active=user.is_active,
        preferred_language=user.preferred_language,
        timezone=user.timezone,
        created_at=user.created_at,
        memberships=summaries,
    )


def _issue_session_token(db: Session, user: User) -> TokenResponse:
    token, jti, expires_at = create_access_token(
        subject=str(user.id),
        extra_claims={"email": user.email, "is_super_admin": user.is_super_admin},
    )
    session = UserSession(user_id=user.id, token_jti=jti, expires_at=expires_at)
    db.add(session)
    db.commit()
    return TokenResponse(
        access_token=token,
        expires_at=expires_at,
        user=build_user_response(db, user),
    )


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def register(payload: RegisterRequest, db: Session = Depends(get_db)) -> TokenResponse:
    email = payload.email.strip().lower()
    if db.scalar(select(User).where(User.email == email)):
        raise ConflictError("An account with this email already exists.")

    pwd_err = validate_password_strength(payload.password)
    if pwd_err:
        raise AppError(pwd_err, status_code=422, code="weak_password")

    user = User(
        email=email,
        full_name=payload.full_name.strip(),
        password_hash=hash_password(payload.password),
        is_super_admin=False,
        is_active=True,
    )
    db.add(user)
    db.flush()
    record_audit_log(
        db,
        action="user.register",
        resource_type="user",
        resource_id=str(user.id),
        user_id=user.id,
        metadata={"email": user.email},
    )
    return _issue_session_token(db, user)


@router.post("/login", response_model=TokenResponse)
def login(payload: LoginRequest, db: Session = Depends(get_db)) -> TokenResponse:
    email = payload.email.strip().lower()
    user = db.scalar(select(User).where(User.email == email))
    if not user or not verify_password(payload.password, user.password_hash):
        raise UnauthorizedError("Invalid email or password.")
    if not user.is_active:
        raise UnauthorizedError("Your account has been deactivated.")

    record_audit_log(
        db,
        action="user.login",
        resource_type="user",
        resource_id=str(user.id),
        user_id=user.id,
    )
    return _issue_session_token(db, user)


@router.post("/logout", response_model=MessageResponse)
def logout(auth: AuthContext = Depends(get_current_auth), db: Session = Depends(get_db)) -> MessageResponse:
    auth.session.revoked_at = datetime.now(timezone.utc)
    record_audit_log(
        db,
        action="user.logout",
        resource_type="session",
        resource_id=str(auth.session.id),
        user_id=auth.user.id,
        commit=True,
    )
    return MessageResponse(message="Logged out successfully.")


@router.get("/me", response_model=UserResponse)
def get_me(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> UserResponse:
    return build_user_response(db, user)


@router.post("/password-reset/request", response_model=MessageResponse)
def request_password_reset(payload: PasswordResetRequest, db: Session = Depends(get_db)) -> MessageResponse:
    email = payload.email.strip().lower()
    user = db.scalar(select(User).where(User.email == email, User.is_active.is_(True)))
    if user:
        raw_token = generate_secure_token(32)
        reset_row = PasswordResetToken(
            user_id=user.id,
            token_hash=hash_token(raw_token),
            expires_at=datetime.now(timezone.utc)
            + timedelta(minutes=settings.PASSWORD_RESET_TOKEN_EXPIRE_MINUTES),
        )
        db.add(reset_row)
        record_audit_log(
            db,
            action="user.password_reset_requested",
            resource_type="user",
            resource_id=str(user.id),
            user_id=user.id,
        )
        db.commit()
        reset_url = f"{settings.FRONTEND_URL.rstrip('/')}/login?reset_token={raw_token}"
        email_service.send_password_reset_email(to_email=user.email, reset_url=reset_url)

    return MessageResponse(
        message="If an account with that email exists, password reset instructions have been sent."
    )


@router.post("/password-reset/confirm", response_model=MessageResponse)
def confirm_password_reset(
    payload: PasswordResetConfirmRequest, db: Session = Depends(get_db)
) -> MessageResponse:
    pwd_err = validate_password_strength(payload.new_password)
    if pwd_err:
        raise AppError(pwd_err, status_code=422, code="weak_password")

    hashed = hash_token(payload.token.strip())
    token_row = db.scalar(select(PasswordResetToken).where(PasswordResetToken.token_hash == hashed))
    if not token_row or token_row.used_at is not None:
        raise AppError("Invalid or already used password reset token.", status_code=400, code="invalid_token")
    if _as_utc(token_row.expires_at) <= datetime.now(timezone.utc):
        raise AppError("Password reset token has expired.", status_code=400, code="expired_token")

    user = db.scalar(select(User).where(User.id == token_row.user_id))
    if not user:
        raise AppError("User account not found.", status_code=404, code="not_found")

    user.password_hash = hash_password(payload.new_password)
    token_row.used_at = datetime.now(timezone.utc)

    # Revoke all active sessions on password reset
    active_sessions = db.scalars(
        select(UserSession).where(UserSession.user_id == user.id, UserSession.revoked_at.is_(None))
    ).all()
    now = datetime.now(timezone.utc)
    for sess in active_sessions:
        sess.revoked_at = now

    record_audit_log(
        db,
        action="user.password_reset_completed",
        resource_type="user",
        resource_id=str(user.id),
        user_id=user.id,
        commit=True,
    )
    return MessageResponse(message="Password has been reset successfully. Please sign in.")


@router.post("/change-password", response_model=MessageResponse)
def change_password(
    payload: ChangePasswordRequest,
    auth: AuthContext = Depends(get_current_auth),
    db: Session = Depends(get_db),
) -> MessageResponse:
    if not verify_password(payload.current_password, auth.user.password_hash):
        raise UnauthorizedError("Current password is incorrect.")
    pwd_err = validate_password_strength(payload.new_password)
    if pwd_err:
        raise AppError(pwd_err, status_code=422, code="weak_password")

    auth.user.password_hash = hash_password(payload.new_password)
    record_audit_log(
        db,
        action="user.password_changed",
        resource_type="user",
        resource_id=str(auth.user.id),
        user_id=auth.user.id,
        commit=True,
    )
    return MessageResponse(message="Password updated successfully.")


@router.get("/sessions", response_model=list[dict])
def list_sessions(auth: AuthContext = Depends(get_current_auth), db: Session = Depends(get_db)) -> list[dict]:
    sessions = db.scalars(
        select(UserSession)
        .where(UserSession.user_id == auth.user.id)
        .order_by(UserSession.created_at.desc())
        .limit(20)
    ).all()
    return [
        {
            "id": str(s.id),
            "is_current": s.id == auth.session.id,
            "created_at": s.created_at.isoformat(),
            "expires_at": s.expires_at.isoformat(),
            "revoked_at": s.revoked_at.isoformat() if s.revoked_at else None,
        }
        for s in sessions
    ]


@router.delete("/sessions/{session_id}", response_model=MessageResponse)
def revoke_session(
    session_id: UUID,
    auth: AuthContext = Depends(get_current_auth),
    db: Session = Depends(get_db),
) -> MessageResponse:
    sess = db.scalar(
        select(UserSession).where(UserSession.id == session_id, UserSession.user_id == auth.user.id)
    )
    if not sess:
        raise AppError("Session not found.", status_code=404, code="not_found")
    sess.revoked_at = datetime.now(timezone.utc)
    db.commit()
    return MessageResponse(message="Session revoked.")
