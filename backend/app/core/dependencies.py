from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Callable, Optional, Set
from uuid import UUID

import jwt
from fastapi import Depends, Header, Query
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session, joinedload

from app.core.database import get_db
from app.core.exceptions import ForbiddenError, UnauthorizedError
from app.core.security import decode_access_token
from app.models import (
    Organization,
    OrganizationMember,
    Role,
    RolePermission,
    User,
    UserSession,
)

bearer_scheme = HTTPBearer(auto_error=False)


def _as_utc(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


@dataclass
class AuthContext:
    user: User
    session: UserSession
    token: str


@dataclass
class OrgContext:
    user: User
    organization: Organization
    membership: Optional[OrganizationMember]
    role_name: str
    permissions: Set[str]


def get_current_auth(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer_scheme),
    token_query: Optional[str] = Query(default=None, alias="access_token"),
    db: Session = Depends(get_db),
) -> AuthContext:
    """Validate Bearer JWT token and verify the session has not been revoked."""
    raw_token = credentials.credentials if credentials else token_query
    if not raw_token:
        raise UnauthorizedError("Missing authentication token.")

    try:
        payload = decode_access_token(raw_token)
    except jwt.ExpiredSignatureError:
        raise UnauthorizedError("Session token has expired. Please sign in again.")
    except jwt.InvalidTokenError:
        raise UnauthorizedError("Invalid authentication token.")

    sub = payload.get("sub")
    jti = payload.get("jti")
    if not sub or not jti:
        raise UnauthorizedError("Malformed authentication token.")

    try:
        user_id = UUID(str(sub))
    except ValueError:
        raise UnauthorizedError("Invalid token subject.")

    session = db.scalar(select(UserSession).where(UserSession.token_jti == jti, UserSession.user_id == user_id))
    if not session or session.revoked_at is not None:
        raise UnauthorizedError("Session has been revoked. Please sign in again.")
    if _as_utc(session.expires_at) <= datetime.now(timezone.utc):
        raise UnauthorizedError("Session has expired. Please sign in again.")

    user = db.scalar(select(User).where(User.id == user_id))
    if not user or not user.is_active:
        raise UnauthorizedError("User account is inactive or unavailable.")

    return AuthContext(user=user, session=session, token=raw_token)


def get_current_user(auth: AuthContext = Depends(get_current_auth)) -> User:
    return auth.user


def require_super_admin(user: User = Depends(get_current_user)) -> User:
    if not user.is_super_admin:
        raise ForbiddenError("Super Administrator privileges are required.")
    return user


def _load_role_permissions(db: Session, role_id: UUID) -> Set[str]:
    rows = db.scalars(
        select(RolePermission)
        .options(joinedload(RolePermission.permission))
        .where(RolePermission.role_id == role_id)
    ).all()
    return {rp.permission.code for rp in rows if rp.permission}


def resolve_org_context(
    db: Session,
    user: User,
    organization_id: Optional[UUID],
) -> OrgContext:
    """Resolve and strictly authorize an organization context for a user."""
    if organization_id is None:
        membership = db.scalar(
            select(OrganizationMember)
            .join(Organization, Organization.id == OrganizationMember.organization_id)
            .options(joinedload(OrganizationMember.organization), joinedload(OrganizationMember.role))
            .where(
                OrganizationMember.user_id == user.id,
                OrganizationMember.status == "Active",
                Organization.status == "active",
            )
            .order_by(OrganizationMember.joined_at.asc())
        )
        if not membership:
            raise ForbiddenError("You do not belong to any active organization yet.")
        perms = _load_role_permissions(db, membership.role_id)
        return OrgContext(
            user=user,
            organization=membership.organization,
            membership=membership,
            role_name=membership.role.name,
            permissions=perms,
        )

    org = db.scalar(select(Organization).where(Organization.id == organization_id))
    if not org or org.status != "active":
        raise ForbiddenError("Organization is unavailable or inactive.")

    membership = db.scalar(
        select(OrganizationMember)
        .options(joinedload(OrganizationMember.role))
        .where(
            OrganizationMember.organization_id == organization_id,
            OrganizationMember.user_id == user.id,
            OrganizationMember.status == "Active",
        )
    )
    if not membership:
        raise ForbiddenError("Access denied: you are not an active member of this organization.")

    perms = _load_role_permissions(db, membership.role_id)
    return OrgContext(
        user=user,
        organization=org,
        membership=membership,
        role_name=membership.role.name,
        permissions=perms,
    )


def get_org_context(
    x_organization_id: Optional[str] = Header(default=None, alias="X-Organization-Id"),
    organization_id_query: Optional[str] = Query(default=None, alias="organization_id"),
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrgContext:
    raw_org_id = x_organization_id or organization_id_query
    parsed_org_id: Optional[UUID] = None
    if raw_org_id:
        try:
            parsed_org_id = UUID(raw_org_id.strip())
        except ValueError:
            raise ForbiddenError("Invalid organization identifier.")
    return resolve_org_context(db, user, parsed_org_id)


def require_permission(permission_code: str) -> Callable[[OrgContext], OrgContext]:
    """Dependency factory enforcing RBAC permission within the active organization."""

    def _checker(ctx: OrgContext = Depends(get_org_context)) -> OrgContext:
        if ctx.user.is_super_admin or permission_code in ctx.permissions:
            return ctx
        raise ForbiddenError(f"Missing required permission: {permission_code}")

    return _checker
