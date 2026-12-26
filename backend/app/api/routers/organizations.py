import re
from datetime import datetime, timezone
from typing import List
from uuid import UUID

from fastapi import APIRouter, Depends, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session, joinedload

from app.core.config import get_settings
from app.core.database import get_db
from app.core.dependencies import (
    OrgContext,
    get_current_user,
    get_org_context,
    require_permission,
    require_super_admin,
)
from app.core.exceptions import AppError, ConflictError, ForbiddenError, NotFoundError
from app.models import (
    Document,
    Organization,
    OrganizationMember,
    OrganizationRequest,
    OrganizationSettings,
    Role,
    User,
)
from app.schemas.common import MessageResponse
from app.schemas.organization import (
    MemberRoleUpdateRequest,
    OrganizationCreateRequest,
    OrganizationMemberResponse,
    OrganizationRequestResponse,
    OrganizationResponse,
    OrganizationReviewRequest,
    OrganizationUpdateRequest,
)
from app.services.audit_service import create_notification, record_audit_log

router = APIRouter(prefix="/organizations", tags=["Organizations"])
settings = get_settings()

DEFAULT_GUARDRAIL_POLICIES = {
    "only_retrieved_documents": True,
    "require_citations": True,
    "reject_unsupported_claims": True,
    "reject_unrelated_questions": True,
    "enforce_evidence_threshold": True,
    "display_fallback_on_insufficient": True,
    "prompt_injection_protection": True,
    "min_evidence_score": 50,
}

DEFAULT_NOTIFICATION_PREFS = {
    "document_upload": True,
    "indexing_complete": True,
    "guardrail_alerts": True,
}


def _slugify(name: str) -> str:
    base = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    return base or "organization"


def _unique_slug(db: Session, name: str) -> str:
    base = _slugify(name)
    slug = base
    counter = 1
    while db.scalar(select(Organization).where(Organization.slug == slug)):
        counter += 1
        slug = f"{base}-{counter}"
    return slug


def _to_org_response(db: Session, org: Organization) -> OrganizationResponse:
    member_count = db.scalar(
        select(func.count(OrganizationMember.id)).where(OrganizationMember.organization_id == org.id)
    ) or 0
    doc_count = db.scalar(
        select(func.count(Document.id)).where(Document.organization_id == org.id)
    ) or 0
    return OrganizationResponse(
        id=org.id,
        name=org.name,
        slug=org.slug,
        description=org.description,
        logo_data=org.logo_data,
        status=org.status,
        created_at=org.created_at,
        member_count=int(member_count),
        document_count=int(doc_count),
    )


@router.get("", response_model=List[OrganizationResponse])
def list_my_organizations(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> List[OrganizationResponse]:
    orgs = db.scalars(
        select(Organization)
        .join(OrganizationMember, OrganizationMember.organization_id == Organization.id)
        .where(
            OrganizationMember.user_id == user.id,
            OrganizationMember.status == "Active",
            Organization.status == "active",
        )
        .order_by(Organization.name.asc())
    ).all()
    return [_to_org_response(db, org) for org in orgs]


@router.post("/requests", response_model=OrganizationRequestResponse, status_code=status.HTTP_201_CREATED)
def request_organization(
    payload: OrganizationCreateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> OrganizationRequestResponse:
    name = payload.organization_name.strip()
    existing_pending = db.scalar(
        select(OrganizationRequest).where(
            OrganizationRequest.requested_by == user.id,
            func.lower(OrganizationRequest.organization_name) == name.lower(),
            OrganizationRequest.status == "pending",
        )
    )
    if existing_pending:
        raise ConflictError("You already have a pending request for this organization name.")

    req = OrganizationRequest(
        requested_by=user.id,
        organization_name=name,
        description=payload.description.strip(),
        status="pending",
    )
    db.add(req)
    db.flush()
    record_audit_log(
        db,
        action="organization.requested",
        resource_type="organization_request",
        resource_id=str(req.id),
        user_id=user.id,
        metadata={"organization_name": name},
        commit=True,
    )
    db.refresh(req)
    return OrganizationRequestResponse(
        id=req.id,
        requested_by=req.requested_by,
        requester_name=user.full_name,
        requester_email=user.email,
        organization_name=req.organization_name,
        description=req.description,
        status=req.status,
        reviewed_by=req.reviewed_by,
        review_note=req.review_note,
        organization_id=req.organization_id,
        reviewed_at=req.reviewed_at,
        created_at=req.created_at,
    )


@router.get("/requests", response_model=List[OrganizationRequestResponse])
def list_organization_requests(
    user: User = Depends(get_current_user), db: Session = Depends(get_db)
) -> List[OrganizationRequestResponse]:
    stmt = select(OrganizationRequest).order_by(OrganizationRequest.created_at.desc())
    if not user.is_super_admin:
        stmt = stmt.where(OrganizationRequest.requested_by == user.id)
    rows = db.scalars(stmt).all()

    user_ids = {r.requested_by for r in rows}
    users_by_id = (
        {u.id: u for u in db.scalars(select(User).where(User.id.in_(user_ids))).all()}
        if user_ids
        else {}
    )
    return [
        OrganizationRequestResponse(
            id=r.id,
            requested_by=r.requested_by,
            requester_name=users_by_id[r.requested_by].full_name if r.requested_by in users_by_id else None,
            requester_email=users_by_id[r.requested_by].email if r.requested_by in users_by_id else None,
            organization_name=r.organization_name,
            description=r.description,
            status=r.status,
            reviewed_by=r.reviewed_by,
            review_note=r.review_note,
            organization_id=r.organization_id,
            reviewed_at=r.reviewed_at,
            created_at=r.created_at,
        )
        for r in rows
    ]


@router.post("/requests/{request_id}/review", response_model=OrganizationRequestResponse)
def review_organization_request(
    request_id: UUID,
    payload: OrganizationReviewRequest,
    admin: User = Depends(require_super_admin),
    db: Session = Depends(get_db),
) -> OrganizationRequestResponse:
    req = db.scalar(select(OrganizationRequest).where(OrganizationRequest.id == request_id))
    if not req:
        raise NotFoundError("Organization request not found.")
    if req.status != "pending":
        raise ConflictError(f"Organization request has already been {req.status}.")

    now = datetime.now(timezone.utc)
    req.reviewed_by = admin.id
    req.review_note = payload.review_note
    req.reviewed_at = now

    if payload.action == "reject":
        req.status = "rejected"
        record_audit_log(
            db,
            action="organization.request_rejected",
            resource_type="organization_request",
            resource_id=str(req.id),
            user_id=admin.id,
            metadata={"organization_name": req.organization_name, "note": payload.review_note},
            commit=True,
        )
    else:
        org = Organization(
            name=req.organization_name,
            slug=_unique_slug(db, req.organization_name),
            description=req.description,
            status="active",
            created_by=req.requested_by,
        )
        db.add(org)
        db.flush()

        org_admin_role = db.scalar(select(Role).where(Role.name == "org_admin"))
        if not org_admin_role:
            raise AppError("System role 'org_admin' is missing.", status_code=500)

        member = OrganizationMember(
            organization_id=org.id,
            user_id=req.requested_by,
            role_id=org_admin_role.id,
            department="Operations",
            status="Active",
        )
        db.add(member)
        db.add(
            OrganizationSettings(
                organization_id=org.id,
                llm_model=settings.GEMINI_MODEL,
                embedding_model=settings.GEMINI_EMBEDDING_MODEL,
                max_file_size_mb=settings.MAX_FILE_SIZE_MB,
                guardrail_policies_json=dict(DEFAULT_GUARDRAIL_POLICIES),
                notification_prefs_json=dict(DEFAULT_NOTIFICATION_PREFS),
            )
        )
        req.status = "approved"
        req.organization_id = org.id
        create_notification(
            db,
            organization_id=org.id,
            user_id=req.requested_by,
            title="Organization approved",
            detail=f"{org.name} is now active.",
            category="green",
        )
        record_audit_log(
            db,
            action="organization.approved",
            resource_type="organization",
            resource_id=str(org.id),
            organization_id=org.id,
            user_id=admin.id,
            metadata={"organization_name": org.name, "owner_id": str(req.requested_by)},
            commit=True,
        )

    db.refresh(req)
    requester = db.scalar(select(User).where(User.id == req.requested_by))
    return OrganizationRequestResponse(
        id=req.id,
        requested_by=req.requested_by,
        requester_name=requester.full_name if requester else None,
        requester_email=requester.email if requester else None,
        organization_name=req.organization_name,
        description=req.description,
        status=req.status,
        reviewed_by=req.reviewed_by,
        review_note=req.review_note,
        organization_id=req.organization_id,
        reviewed_at=req.reviewed_at,
        created_at=req.created_at,
    )


@router.get("/current", response_model=OrganizationResponse)
def get_current_organization(
    ctx: OrgContext = Depends(get_org_context), db: Session = Depends(get_db)
) -> OrganizationResponse:
    return _to_org_response(db, ctx.organization)


@router.patch("/current", response_model=OrganizationResponse)
def update_current_organization(
    payload: OrganizationUpdateRequest,
    ctx: OrgContext = Depends(require_permission("org:manage")),
    db: Session = Depends(get_db),
) -> OrganizationResponse:
    if payload.name is not None:
        ctx.organization.name = payload.name.strip()
    if payload.description is not None:
        ctx.organization.description = payload.description.strip()
    if payload.logo_data is not None:
        if len(payload.logo_data) > 3_000_000:
            raise AppError("Logo image payload is too large.", status_code=400)
        ctx.organization.logo_data = payload.logo_data or None

    record_audit_log(
        db,
        action="organization.updated",
        resource_type="organization",
        resource_id=str(ctx.organization.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        commit=True,
    )
    db.refresh(ctx.organization)
    return _to_org_response(db, ctx.organization)


@router.get("/current/members", response_model=List[OrganizationMemberResponse])
def list_organization_members(
    ctx: OrgContext = Depends(require_permission("users:view")),
    db: Session = Depends(get_db),
) -> List[OrganizationMemberResponse]:
    members = db.scalars(
        select(OrganizationMember)
        .options(joinedload(OrganizationMember.user), joinedload(OrganizationMember.role))
        .where(OrganizationMember.organization_id == ctx.organization.id)
        .order_by(OrganizationMember.joined_at.asc())
    ).all()
    return [
        OrganizationMemberResponse(
            id=m.id,
            user_id=m.user_id,
            full_name=m.user.full_name,
            email=m.user.email,
            department=m.department,
            role_name=m.role.name,
            role_display_name=m.role.display_name,
            status=m.status,
            joined_at=m.joined_at,
        )
        for m in members
        if m.user and m.role
    ]


@router.patch("/current/members/{member_id}", response_model=OrganizationMemberResponse)
def update_organization_member(
    member_id: UUID,
    payload: MemberRoleUpdateRequest,
    ctx: OrgContext = Depends(require_permission("users:manage")),
    db: Session = Depends(get_db),
) -> OrganizationMemberResponse:
    member = db.scalar(
        select(OrganizationMember)
        .options(joinedload(OrganizationMember.user), joinedload(OrganizationMember.role))
        .where(
            OrganizationMember.id == member_id,
            OrganizationMember.organization_id == ctx.organization.id,
        )
    )
    if not member:
        raise NotFoundError("Organization member not found.")

    role = db.scalar(select(Role).where(Role.name == payload.role_name))
    if not role or role.name == "super_admin":
        raise AppError("Invalid organization role specified.", status_code=400)

    if member.user_id == ctx.user.id and role.name != "org_admin" and not ctx.user.is_super_admin:
        raise ForbiddenError("You cannot demote your own organization administrator role.")

    old_role = member.role.name
    member.role_id = role.id
    if payload.department is not None:
        member.department = payload.department.strip()
    if payload.status is not None:
        member.status = payload.status

    record_audit_log(
        db,
        action="member.role_updated",
        resource_type="organization_member",
        resource_id=str(member.id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"old_role": old_role, "new_role": role.name, "status": member.status},
        commit=True,
    )
    db.refresh(member)
    return OrganizationMemberResponse(
        id=member.id,
        user_id=member.user_id,
        full_name=member.user.full_name,
        email=member.user.email,
        department=member.department,
        role_name=role.name,
        role_display_name=role.display_name,
        status=member.status,
        joined_at=member.joined_at,
    )


@router.delete("/current/members/{member_id}", response_model=MessageResponse)
def remove_organization_member(
    member_id: UUID,
    ctx: OrgContext = Depends(require_permission("users:manage")),
    db: Session = Depends(get_db),
) -> MessageResponse:
    member = db.scalar(
        select(OrganizationMember).where(
            OrganizationMember.id == member_id,
            OrganizationMember.organization_id == ctx.organization.id,
        )
    )
    if not member:
        raise NotFoundError("Organization member not found.")
    if member.user_id == ctx.user.id:
        raise ForbiddenError("You cannot remove yourself from the organization.")

    target_user_id = member.user_id
    db.delete(member)
    record_audit_log(
        db,
        action="member.removed",
        resource_type="organization_member",
        resource_id=str(member_id),
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        metadata={"removed_user_id": str(target_user_id)},
        commit=True,
    )
    return MessageResponse(message="Member removed from organization.")
