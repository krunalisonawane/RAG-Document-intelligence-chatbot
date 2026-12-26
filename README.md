# DocuMind AI — Enterprise RAG Document Intelligence Chatbot

DocuMind AI is a multi-tenant Enterprise Retrieval-Augmented Generation (RAG) Document Intelligence platform with strict organization isolation, source citation traceability, and hallucination guardrails.

---

## Key Features

- **Multi-Tenant Organizations & RBAC:** Organization request & Super Admin approval workflow, email invitations, organization switching, and role-based permissions (`Super Admin`, `Enterprise Administrator`, `Member`, `Analyst`, `Viewer`) plus document-level access policies (`org_wide` / `restricted`).
- **Authentication & Security:** JWT authentication with server-side session revocation (`user_sessions`), bcrypt password hashing, password strength validation, and single-use, time-limited password-reset & invitation tokens via Gmail SMTP.
- **Document Lifecycle & Multi-Format Parsing:** Up to 25 MB uploads across `PDF`, `DOCX`, `TXT`, `CSV`, `XLSX`, `PPTX`, `HTML`, `Markdown`, `JSON`, and OCR images (`PNG`, `JPG`, `WEBP`, `TIFF`, `BMP`) with SHA-256 deduplication, live processing status (`Uploaded` → `Processing` → `Extracting text` → `Chunking` → `Generating embeddings` → `Indexing` → `Completed`/`Failed`), preview, download, replace, reprocess, and synchronized deletion.
- **RAG Pipeline (LangChain + Gemini + FAISS):** Structure-aware recursive chunking (`RecursiveCharacterTextSplitter`), centralized multilingual embeddings (`gemini-embedding-001` for English, Hindi, and Gujarati), per-organization persistent FAISS indexes (`IndexIDMap2` + `IndexFlatIP`), hybrid FAISS + BM25 retrieval, and streaming Gemini responses.
- **Source Traceability & Source Explorer:** Clickable inline citations `[1]`, `[2]` opening exact document passages with page/section/sheet/slide metadata and chunk IDs.
- **Hallucination Guardrails:** Prompt injection screening, retrieval relevance thresholds, citation index validation, grounding overlap scoring, automated fallback when unsupported, and persisted `guardrail_logs`.
- **Analytics & Audit Logging:** PostgreSQL-backed KPIs, query trends, latency metrics, verification pass rates, department/document breakdowns, and restricted admin audit logs.

---

## Prerequisites

- **Python 3.11+**
- **Node.js 20+** and **npm**
- **Docker & Docker Compose** *(recommended for PostgreSQL + containerized backend)* — or local Python + SQLite fallback for laptop development without Docker/PostgreSQL
- **Google Gemini API Key** (from Google AI Studio)
- **Gmail Account with App Password** *(for SMTP invitations, password resets, and notifications)*
- **Tesseract OCR** *(optional on Windows host if running OCR outside Docker; pre-installed in `backend/Dockerfile`)*

---

## Environment Setup

1. Copy the backend environment template:
   ```bash
   cp backend/.env.example backend/.env
   ```
2. Edit `backend/.env` and configure:
   - **JWT Secret:** Set a strong random string for `JWT_SECRET_KEY`.
   - **Gemini API:** Set `GEMINI_API_KEY=<your-google-gemini-api-key>`, `GEMINI_MODEL=gemini-2.5-flash`, `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`.
     - If `GEMINI_API_KEY` is omitted during offline local development, set `EMBEDDING_FALLBACK_LOCAL=true` to allow local indexing/search tests (AI generation still requires a valid `GEMINI_API_KEY`).
   - **Gmail SMTP Configuration:**
     1. Enable 2-Step Verification on your Google account.
     2. Create an App Password in Google Account → Security → App passwords.
     3. Set in `backend/.env`:
        ```env
        SMTP_HOST=smtp.gmail.com
        SMTP_PORT=587
        SMTP_USE_TLS=true
        SMTP_USER=your-email@gmail.com
        SMTP_APP_PASSWORD=your-16-char-app-password
        SMTP_FROM_NAME=DocuMind AI
        SMTP_FROM_EMAIL=your-email@gmail.com
        ```
   - **Bootstrap Super Admin:** Configure `BOOTSTRAP_SUPER_ADMIN_EMAIL` and `BOOTSTRAP_SUPER_ADMIN_PASSWORD` to seed the initial Super Administrator on startup.

---

## Option A: Running with Docker Compose (PostgreSQL + Backend)

```bash
docker compose up --build -d
```

This starts:
- `postgres:16-alpine` on port `5432` with persistent volume `postgres_data`
- `backend` (FastAPI + Alembic `upgrade head`) on `http://localhost:8000` with persistent volumes `document_storage` and `faiss_indexes`

Then start the frontend locally:
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:8443` (Vite proxies `/api` and `/health` to `http://127.0.0.1:8000`).

---

## Option B: Running Locally Without Docker / PostgreSQL

The backend supports local SQLite (`DATABASE_URL=sqlite:///./data/documind.db`) with identical SQLAlchemy models and Alembic migrations.

### 1. Backend Setup
```bash
cd backend
python -m venv .venv

# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate

pip install -r requirements.txt
alembic upgrade head
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```
API docs are available at `http://localhost:8000/docs`.

### 2. Frontend Setup
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:8443`.

---

## Database Setup & Migrations

```bash
cd backend
# Apply all migrations
alembic upgrade head

# Create a new migration after model changes
alembic revision --autogenerate -m "describe_change"
```
To switch to PostgreSQL later, set `DATABASE_URL=postgresql+psycopg://user:password@host:5432/documind` in `backend/.env` and run `alembic upgrade head`.

---

## Running Tests

### Backend Tests (Pytest)
```bash
cd backend
.\.venv\Scripts\pytest.exe -v
```
Covers authentication, JWT/session revocation, password reset, organization requests/approvals, invitations, RBAC, multi-tenant isolation, document lifecycle (25 MB limit, validation, SHA-256 dedup, indexing, synchronized deletion), RAG citations, and hallucination guardrails.

### Frontend Build & Integration Tests
```bash
cd frontend
npx tsc --noEmit
npm run build
node --experimental-strip-types --test tests/api-integration.test.ts
```

---

## Troubleshooting

- **`GEMINI_API_KEY is not configured`**: Add a valid Gemini API key in `backend/.env` and restart the backend.
- **SMTP emails not arriving**: Ensure you are using a Gmail **App Password** (not your regular Gmail password) and port `587` with `SMTP_USE_TLS=true`.
- **OCR fails on scanned PDFs/images**: Install Tesseract OCR (`tesseract-ocr`) and set `TESSERACT_CMD` in `backend/.env` if `tesseract` is not in `PATH` (handled automatically inside Docker).
- **Port 8443 or 8000 already in use**: Stop conflicting processes or override `PORT` for Vite and `--port` for Uvicorn.
