from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import hash_password
from app.models import Permission, Role, RolePermission, User

PERMISSIONS: list[tuple[str, str]] = [
    ("org:manage", "Manage organization settings and metadata"),
    ("org:approve", "Approve or reject organization creation requests"),
    ("users:manage", "Invite users, assign roles, and manage organization members"),
    ("users:view", "View organization members"),
    ("documents:upload", "Upload and update documents"),
    ("documents:delete", "Delete documents and reindex library"),
    ("documents:view", "View, preview, and download authorized documents"),
    ("documents:permissions", "Configure document-level access policies"),
    ("chat:ask", "Query the AI Assistant"),
    ("chat:share", "Share conversations with organization members"),
    ("analytics:view", "View organization analytics and usage dashboards"),
    ("guardrails:view", "View guardrail logs and verification status"),
    ("guardrails:manage", "Configure guardrail thresholds and policies"),
    ("settings:view", "View organization settings"),
    ("settings:manage", "Modify organization AI, security, and notification settings"),
    ("audit:view", "View organization audit logs"),
]

ROLE_DEFINITIONS: dict[str, dict[str, object]] = {
    "super_admin": {
        "display_name": "Super Administrator",
        "description": "Platform-wide administrator who approves organizations and oversees governance.",
        "permissions": [code for code, _ in PERMISSIONS],
    },
    "org_admin": {
        "display_name": "Enterprise Administrator",
        "description": "Organization administrator with full control over members, documents, guardrails, and settings.",
        "permissions": [code for code, _ in PERMISSIONS if code != "org:approve"],
    },
    "member": {
        "display_name": "Member",
        "description": "Standard organization user who can upload documents, chat, share conversations, and view sources.",
        "permissions": [
            "users:view",
            "documents:upload",
            "documents:view",
            "chat:ask",
            "chat:share",
            "analytics:view",
            "guardrails:view",
            "settings:view",
        ],
    },
    "analyst": {
        "display_name": "Analyst",
        "description": "Read-oriented analyst with access to chat, source exploration, analytics, and guardrails.",
        "permissions": [
            "users:view",
            "documents:view",
            "chat:ask",
            "chat:share",
            "analytics:view",
            "guardrails:view",
            "settings:view",
        ],
    },
    "viewer": {
        "display_name": "Viewer",
        "description": "Read-only member who can view authorized documents and ask AI Assistant questions.",
        "permissions": [
            "documents:view",
            "chat:ask",
            "settings:view",
        ],
    },
}


def seed_rbac_and_bootstrap_admin(db: Session) -> None:
    """Ensure baseline RBAC roles/permissions and optional bootstrap super admin exist."""
    existing_perms = {
        p.code: p for p in db.scalars(select(Permission)).all()
    }
    for code, desc in PERMISSIONS:
        if code not in existing_perms:
            perm = Permission(code=code, description=desc)
            db.add(perm)
            existing_perms[code] = perm
    db.flush()

    existing_roles = {r.name: r for r in db.scalars(select(Role)).all()}
    for role_name, meta in ROLE_DEFINITIONS.items():
        role = existing_roles.get(role_name)
        if not role:
            role = Role(
                name=role_name,
                display_name=str(meta["display_name"]),
                description=str(meta["description"]),
                is_system=True,
            )
            db.add(role)
            db.flush()
            existing_roles[role_name] = role

        current_perm_ids = {
            rp.permission_id
            for rp in db.scalars(select(RolePermission).where(RolePermission.role_id == role.id)).all()
        }
        for perm_code in meta["permissions"]:  # type: ignore[attr-defined]
            perm = existing_perms[perm_code]
            if perm.id not in current_perm_ids:
                db.add(RolePermission(role_id=role.id, permission_id=perm.id))

    settings = get_settings()
    if settings.BOOTSTRAP_SUPER_ADMIN_EMAIL and settings.BOOTSTRAP_SUPER_ADMIN_PASSWORD:
        email = settings.BOOTSTRAP_SUPER_ADMIN_EMAIL.strip().lower()
        existing_admin = db.scalar(select(User).where(User.email == email))
        if not existing_admin:
            admin = User(
                email=email,
                full_name=settings.BOOTSTRAP_SUPER_ADMIN_NAME or "System Administrator",
                password_hash=hash_password(settings.BOOTSTRAP_SUPER_ADMIN_PASSWORD),
                is_super_admin=True,
                is_active=True,
            )
            db.add(admin)

    db.commit()
