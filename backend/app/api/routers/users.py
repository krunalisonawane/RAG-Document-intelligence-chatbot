from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.routers.auth import build_user_response
from app.core.database import get_db
from app.core.dependencies import get_current_user
from app.models import User
from app.schemas.auth import UserProfileUpdateRequest, UserResponse
from app.services.audit_service import record_audit_log

router = APIRouter(prefix="/users", tags=["Users"])


@router.get("/profile", response_model=UserResponse)
def get_profile(user: User = Depends(get_current_user), db: Session = Depends(get_db)) -> UserResponse:
    return build_user_response(db, user)


@router.patch("/profile", response_model=UserResponse)
def update_profile(
    payload: UserProfileUpdateRequest,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> UserResponse:
    if payload.full_name is not None:
        user.full_name = payload.full_name.strip()
    if payload.preferred_language is not None:
        user.preferred_language = payload.preferred_language.strip()
    if payload.timezone is not None:
        user.timezone = payload.timezone.strip()

    record_audit_log(
        db,
        action="user.profile_updated",
        resource_type="user",
        resource_id=str(user.id),
        user_id=user.id,
        commit=True,
    )
    db.refresh(user)
    return build_user_response(db, user)
