from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.core.database import SessionLocal
from app.core.security import generate_secure_token, hash_token
from app.models import PasswordResetToken, User
from tests.conftest import auth_headers, register_and_create_active_org


def test_registration_login_logout_and_jwt_validation(client):
    # Weak password rejected
    weak = client.post(
        "/api/auth/register",
        json={"email": "weak@acme.com", "full_name": "Weak User", "password": "password"},
    )
    assert weak.status_code == 422

    # Valid registration
    reg = client.post(
        "/api/auth/register",
        json={"email": "alice@acme.com", "full_name": "Alice Smith", "password": "Password123!"},
    )
    assert reg.status_code == 201
    token = reg.json()["access_token"]

    # Invalid login
    bad = client.post("/api/auth/login", json={"email": "alice@acme.com", "password": "WrongPassword1!"})
    assert bad.status_code == 401

    # Valid /me with JWT
    me = client.get("/api/auth/me", headers=auth_headers(token))
    assert me.status_code == 200
    assert me.json()["email"] == "alice@acme.com"

    # Logout revokes session
    out = client.post("/api/auth/logout", headers=auth_headers(token))
    assert out.status_code == 200
    me_after = client.get("/api/auth/me", headers=auth_headers(token))
    assert me_after.status_code == 401


def test_password_reset_single_use_and_session_revocation(client):
    reg = client.post(
        "/api/auth/register",
        json={"email": "bob@acme.com", "full_name": "Bob Jones", "password": "Password123!"},
    )
    old_token = reg.json()["access_token"]
    user_id = reg.json()["user"]["id"]

    raw_reset = generate_secure_token(32)
    db = SessionLocal()
    try:
        user = db.scalar(select(User).where(User.email == "bob@acme.com"))
        assert str(user.id) == user_id
        db.add(
            PasswordResetToken(
                user_id=user.id,
                token_hash=hash_token(raw_reset),
                expires_at=datetime.now(timezone.utc) + timedelta(minutes=15),
            )
        )
        db.commit()
    finally:
        db.close()

    confirm = client.post(
        "/api/auth/password-reset/confirm",
        json={"token": raw_reset, "new_password": "NewPassword456!"},
    )
    assert confirm.status_code == 200

    # Old JWT invalidated
    assert client.get("/api/auth/me", headers=auth_headers(old_token)).status_code == 401

    # Token is single-use
    reuse = client.post(
        "/api/auth/password-reset/confirm",
        json={"token": raw_reset, "new_password": "AnotherPassword789!"},
    )
    assert reuse.status_code == 400

    # New password works
    login = client.post(
        "/api/auth/login",
        json={"email": "bob@acme.com", "password": "NewPassword456!"},
    )
    assert login.status_code == 200


def test_organization_request_approval_rejection_and_invitations(client):
    # User requests two orgs; super admin approves one and rejects the other
    token, org_id = register_and_create_active_org(
        client,
        email="owner@acme.com",
        full_name="Owner One",
        password="Password123!",
        org_name="Acme Corp",
    )

    req2 = client.post(
        "/api/organizations/requests",
        headers=auth_headers(token),
        json={"organization_name": "Rejected Org", "description": "Test reject"},
    )
    assert req2.status_code == 201
    req2_id = req2.json()["id"]

    # Non-super-admin cannot approve
    non_admin_review = client.post(
        f"/api/organizations/requests/{req2_id}/review",
        headers=auth_headers(token),
        json={"action": "approve"},
    )
    assert non_admin_review.status_code == 403

    super_token = client.post(
        "/api/auth/login",
        json={"email": "super@documind.com", "password": "SuperAdmin123!"},
    ).json()["access_token"]

    rej = client.post(
        f"/api/organizations/requests/{req2_id}/review",
        headers=auth_headers(super_token),
        json={"action": "reject", "review_note": "Duplicate"},
    )
    assert rej.status_code == 200
    assert rej.json()["status"] == "rejected"

    # Org admin invites a new employee
    inv = client.post(
        "/api/invitations",
        headers=auth_headers(token, org_id),
        json={"email": "employee@acme.com", "role_name": "member", "department": "Engineering"},
    )
    assert inv.status_code == 201
    invite_link = inv.json()["invite_link"]
    raw_invite_token = invite_link.split("invite_token=")[-1]

    verify = client.get(f"/api/invitations/verify?token={raw_invite_token}")
    assert verify.status_code == 200
    assert verify.json()["organization_name"] == "Acme Corp"

    accept = client.post(
        "/api/invitations/accept",
        json={
            "token": raw_invite_token,
            "full_name": "Emp Loyee",
            "password": "EmpPassword123!",
        },
    )
    assert accept.status_code == 200
    emp_token = accept.json()["access_token"]
    assert any(m["organization_id"] == org_id for m in accept.json()["user"]["memberships"])

    # Cannot reuse invitation
    reuse = client.post(
        "/api/invitations/accept",
        json={"token": raw_invite_token, "full_name": "Dup", "password": "EmpPassword123!"},
    )
    assert reuse.status_code == 400

    # Member cannot modify org settings (RBAC check)
    deny_settings = client.put(
        "/api/settings",
        headers=auth_headers(emp_token, org_id),
        json={"temperature": 0.9},
    )
    assert deny_settings.status_code == 403
