from pathlib import Path

from sqlalchemy import select

from app.core.database import SessionLocal
from app.models import DocumentChunk
from app.rag.embeddings import EmbeddingProvider
from app.rag.vector_store import OrgFaissStore
from tests.conftest import auth_headers, register_and_create_active_org


def test_document_upload_validation_dedup_processing_and_deletion(client):
    token, org_id = register_and_create_active_org(
        client,
        email="docadmin@org1.com",
        full_name="Org One Admin",
        password="Password123!",
        org_name="Org One",
    )

    # Unsupported extension
    bad_ext = client.post(
        "/api/documents/upload",
        headers=auth_headers(token, org_id),
        files=[("files", ("malware.exe", b"MZ...", "application/octet-stream"))],
    )
    assert bad_ext.status_code == 400

    # Over 25 MB limit
    oversized = client.post(
        "/api/documents/upload",
        headers=auth_headers(token, org_id),
        files=[("files", ("huge.txt", b"a" * (25 * 1024 * 1024 + 10), "text/plain"))],
    )
    assert oversized.status_code == 413

    # Multi-file upload (TXT + Markdown)
    policy_bytes = (
        b"Annual Leave Policy\n\nEligible full-time employees receive 20 days of paid annual leave per year."
    )
    handbook_bytes = b"# IT Security\n\nMulti-factor authentication (MFA) is mandatory for all corporate accounts."
    up = client.post(
        "/api/documents/upload",
        headers=auth_headers(token, org_id),
        data={"category": "HR Policies", "access_policy": "org_wide"},
        files=[
            ("files", ("leave_policy.txt", policy_bytes, "text/plain")),
            ("files", ("security.md", handbook_bytes, "text/markdown")),
        ],
    )
    assert up.status_code == 201, up.text
    docs = up.json()
    assert len(docs) == 2

    # BackgroundTasks executed synchronously by TestClient; verify Completed status
    doc1 = client.get(f"/api/documents/{docs[0]['id']}", headers=auth_headers(token, org_id))
    assert doc1.status_code == 200
    assert doc1.json()["status"] == "Completed"
    assert doc1.json()["chunk_count"] >= 1

    # Duplicate SHA-256 detection
    dup = client.post(
        "/api/documents/upload",
        headers=auth_headers(token, org_id),
        files=[("files", ("leave_copy.txt", policy_bytes, "text/plain"))],
    )
    assert dup.status_code == 409

    # Download works
    dl = client.get(f"/api/documents/{docs[0]['id']}/download", headers=auth_headers(token, org_id))
    assert dl.status_code == 200
    assert dl.content == policy_bytes

    # Rebuild index works
    reb = client.post("/api/documents/rebuild-index", headers=auth_headers(token, org_id))
    assert reb.status_code == 200

    # Delete removes DB chunks, stored file, and FAISS vector
    db = SessionLocal()
    try:
        chunks_before = db.scalars(select(DocumentChunk)).all()
        assert len(chunks_before) >= 2
    finally:
        db.close()

    del_res = client.delete(f"/api/documents/{docs[0]['id']}", headers=auth_headers(token, org_id))
    assert del_res.status_code == 200
    assert client.get(f"/api/documents/{docs[0]['id']}", headers=auth_headers(token, org_id)).status_code == 404

    # Verify FAISS search no longer returns deleted doc's chunk
    provider = EmbeddingProvider()
    q_vec = provider.embed_query("20 days of paid annual leave")
    from uuid import UUID

    hits = OrgFaissStore.search(UUID(org_id), q_vec, provider=provider.active_provider_name(), top_k=10)
    db = SessionLocal()
    try:
        remaining_ids = {str(c.id) for c in db.scalars(select(DocumentChunk)).all()}
        for cid, _ in hits:
            assert cid in remaining_ids
    finally:
        db.close()


def test_strict_cross_organization_isolation(client):
    token_a, org_a = register_and_create_active_org(
        client,
        email="admina@orga.com",
        full_name="Admin A",
        password="Password123!",
        org_name="Organization A",
    )
    token_b, org_b = register_and_create_active_org(
        client,
        email="adminb@orgb.com",
        full_name="Admin B",
        password="Password123!",
        org_name="Organization B",
    )

    secret_doc = b"Project Phoenix launch budget is $4.5 million USD confidential to Organization A."
    up_a = client.post(
        "/api/documents/upload",
        headers=auth_headers(token_a, org_a),
        files=[("files", ("phoenix_secret.txt", secret_doc, "text/plain"))],
    )
    assert up_a.status_code == 201
    doc_a_id = up_a.json()[0]["id"]

    # Org B user tries passing Org A header -> forbidden
    spoof = client.get("/api/documents", headers=auth_headers(token_b, org_a))
    assert spoof.status_code == 403

    # Org B user tries viewing Org A doc using Org B header -> forbidden
    cross_doc = client.get(f"/api/documents/{doc_a_id}", headers=auth_headers(token_b, org_b))
    assert cross_doc.status_code == 403

    # Org B sources search returns zero Org A chunks
    src_b = client.get("/api/sources/chunks?q=Phoenix", headers=auth_headers(token_b, org_b))
    assert src_b.status_code == 200
    assert src_b.json()["chunks"] == []

    # Org B analytics remain zero
    an_b = client.get("/api/analytics/overview?days=30", headers=auth_headers(token_b, org_b))
    assert an_b.status_code == 200
    assert an_b.json()["documents"]["total"] == 0
