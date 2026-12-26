import os
import shutil
import tempfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

# Configure isolated test environment BEFORE importing app modules
_TEST_ROOT = Path(tempfile.mkdtemp(prefix="documind_test_"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_TEST_ROOT / 'test.db').as_posix()}"
os.environ["STORAGE_DIR"] = str(_TEST_ROOT / "storage")
os.environ["FAISS_DIR"] = str(_TEST_ROOT / "faiss")
os.environ["EMBEDDING_FALLBACK_LOCAL"] = "true"
os.environ["GEMINI_API_KEY"] = ""
os.environ["BOOTSTRAP_SUPER_ADMIN_EMAIL"] = "super@documind.com"
os.environ["BOOTSTRAP_SUPER_ADMIN_PASSWORD"] = "SuperAdmin123!"
os.environ["BOOTSTRAP_SUPER_ADMIN_NAME"] = "Super Admin"
os.environ["SMTP_USER"] = ""
os.environ["SMTP_APP_PASSWORD"] = ""

from app.core.config import get_settings  # noqa: E402

get_settings.cache_clear()

from app.core.database import SessionLocal, engine  # noqa: E402
from app.core.seed import seed_rbac_and_bootstrap_admin  # noqa: E402
from app.main import app  # noqa: E402
from app.models import Base  # noqa: E402


@pytest.fixture(scope="session", autouse=True)
def cleanup_test_dir():
    yield
    engine.dispose()
    shutil.rmtree(_TEST_ROOT, ignore_errors=True)


@pytest.fixture(autouse=True)
def reset_database():
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    db = SessionLocal()
    try:
        seed_rbac_and_bootstrap_admin(db)
    finally:
        db.close()

    for sub in ("storage", "faiss"):
        p = _TEST_ROOT / sub
        if p.exists():
            shutil.rmtree(p, ignore_errors=True)
        p.mkdir(parents=True, exist_ok=True)
    yield


@pytest.fixture()
def client() -> TestClient:
    with TestClient(app) as c:
        yield c


def auth_headers(token: str, org_id: str | None = None) -> dict[str, str]:
    headers = {"Authorization": f"Bearer {token}"}
    if org_id:
        headers["X-Organization-Id"] = org_id
    return headers


def register_and_create_active_org(
    client: TestClient,
    *,
    email: str,
    full_name: str,
    password: str,
    org_name: str,
) -> tuple[str, str]:
    """Register user, request an org, approve as super admin, and return (user_token, org_id)."""
    reg = client.post(
        "/api/auth/register",
        json={"email": email, "full_name": full_name, "password": password},
    )
    assert reg.status_code == 201, reg.text
    user_token = reg.json()["access_token"]

    req = client.post(
        "/api/organizations/requests",
        headers=auth_headers(user_token),
        json={"organization_name": org_name, "description": f"{org_name} workspace"},
    )
    assert req.status_code == 201, req.text
    req_id = req.json()["id"]

    super_login = client.post(
        "/api/auth/login",
        json={"email": "super@documind.com", "password": "SuperAdmin123!"},
    )
    assert super_login.status_code == 200, super_login.text
    super_token = super_login.json()["access_token"]

    review = client.post(
        f"/api/organizations/requests/{req_id}/review",
        headers=auth_headers(super_token),
        json={"action": "approve"},
    )
    assert review.status_code == 200, review.text
    org_id = review.json()["organization_id"]
    return user_token, org_id
