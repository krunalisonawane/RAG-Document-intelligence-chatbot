# Architecture Documentation — DocuMind AI

## 1. High-Level System Architecture

```text
[React + TypeScript + Vite Frontend (:8443)]
        │  REST + Multipart Upload + SSE (/api/*)
        ▼
[FastAPI Backend (:8000)]
  ├── Auth / RBAC / Tenant Guard (JWT + user_sessions + organization_members)
  ├── Document Service (25 MB validation, SHA-256 dedup, local storage, background pipeline)
  ├── RAG Pipeline (LangChain splitter + Gemini Embeddings + Per-Org FAISS + BM25 Hybrid)
  ├── Guardrail Engine (Prompt injection check + Relevance threshold + Citation/Grounding check)
  ├── Email Service (Gmail SMTP TLS)
  └── SQLAlchemy + Alembic ──► PostgreSQL (or SQLite fallback in local dev)
```

---

## 2. Multi-Tenant Data Isolation

Every tenant-owned table (`documents`, `document_chunks`, `document_permissions`, `conversations`, `conversation_messages`, `conversation_shares`, `guardrail_logs`, `audit_logs`, `organization_settings`, `notifications`) includes a non-null `organization_id` foreign key.

- **Request Authorization (`app/core/dependencies.py`):** `get_org_context()` validates the JWT token against active `user_sessions` and verifies that the requested `X-Organization-Id` corresponds to an active `OrganizationMember` row for an `active` organization. Frontend-supplied org IDs are never trusted without DB membership verification.
- **Storage & Vector Isolation:**
  - Uploaded files are stored under `{STORAGE_DIR}/{organization_id}/{document_id}_{safe_filename}`.
  - Vector indexes are stored separately per tenant under `{FAISS_DIR}/{organization_id}/index.faiss` + `metadata.json`.
  - Retrieval queries only open the authenticated organization's FAISS index and filter SQL chunks by `organization_id` and authorized `document_id`s.

---

## 3. RAG Pipeline Design Decisions

1. **Document Parsing (`app/services/parsing_service.py`):**
   - `PDF`: `PyMuPDF` (`fitz`) page-by-page extraction with automatic OCR fallback (`pytesseract` supporting `eng+hin+guj`) on scanned/image pages.
   - `DOCX`: `python-docx` preserving heading sections and tables.
   - `XLSX` / `CSV`: `openpyxl` / `csv` preserving `sheet_name` and tabular rows.
   - `PPTX`: `python-pptx` preserving `slide_number`, slide titles, tables, and speaker notes.
   - `HTML` / `Markdown` / `TXT` / `JSON` / Images (`PNG`, `JPG`, `WEBP`, `TIFF`, `BMP`).
2. **Chunking (`app/rag/chunker.py`):**
   - Uses LangChain's `RecursiveCharacterTextSplitter` (`chunk_size=1000`, `chunk_overlap=180`) applied *per extracted segment* rather than flattening the whole file first. This guarantees every chunk retains accurate `page_number`, `section`, `sheet_name`, or `slide_number` metadata without cross-page drift. Separators include `"। "` for Hindi sentence boundaries alongside standard punctuation.
3. **Embeddings (`app/rag/embeddings.py`):**
   - Centralized in `EmbeddingProvider`, defaulting to Google `gemini-embedding-001` for high-quality multilingual support across English, Hindi, and Gujarati and native Gemini ecosystem compatibility.
   - All vectors are L2-normalized so FAISS inner-product search (`IndexFlatIP`) computes exact cosine similarity.
4. **Vector Synchronization (`app/rag/vector_store.py`):**
   - Uses `faiss.IndexIDMap2(faiss.IndexFlatIP(dim))` so each `DocumentChunk.faiss_vector_id` maps 1:1 to a deterministic 64-bit vector ID in FAISS.
   - Document deletion, replacement, and reprocessing call `OrgFaissStore.remove_vectors(...)` before removing/replacing DB rows, preventing orphaned vectors. Full per-org index rebuild is available via `POST /api/documents/rebuild-index`.
5. **Hybrid Retrieval (`app/rag/retriever.py`):**
   - Combines FAISS cosine similarity (`0.72` weight) with BM25 lexical scoring (`0.28` weight) over authorized chunks inside the active organization, improving recall on exact policy numbers, identifiers, and multilingual keywords.

---

## 4. Hallucination Guardrails (`app/services/guardrail_service.py`)

1. **Pre-Retrieval:** Regex-based prompt injection detection blocks instruction-override and secret-exfiltration prompts before retrieval/generation.
2. **Retrieval Gate:** Rejects if no authorized chunks meet `similarity_threshold`.
3. **Post-Generation Verification:**
   - Rejects out-of-range or fabricated `[N]` citation indices.
   - Enforces citation presence when `require_citations` is enabled.
   - Computes grounded token overlap between the generated answer and the cited chunks, combined with top retrieval relevance, into an `evidence_score` (0–100).
   - Rejects unsupported answers with the exact configured fallback message and logs every decision in `guardrail_logs`.

---

## 5. API Router Groups

Mounted under `/api`:
- `/api/auth` — Register, login, logout, `/me`, password reset, change password, session management
- `/api/users` — Profile retrieval and updates
- `/api/organizations` — Active orgs, org creation requests, Super Admin approve/reject, member management
- `/api/invitations` — Create, list, verify, accept, revoke email invitations
- `/api/documents` — Multi-file upload, search/filter/pagination, preview/download, replace, reprocess, rebuild index, permissions, delete
- `/api/chat` — Synchronous RAG query and SSE streaming query
- `/api/conversations` — List, detail, rename, delete, share, Markdown export, feedback, regenerate
- `/api/sources` — Chunk search, chunk detail with neighbor context & related conversations
- `/api/guardrails` — Summary metrics, paginated logs, policy configuration
- `/api/analytics` — Date-filtered overview KPIs, query trends, citations, departments, notifications
- `/api/settings` — Organization, AI, security, and notification settings
- `/api/audit` — Restricted administrative audit trail
