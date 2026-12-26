from functools import lru_cache
from pathlib import Path
from typing import List

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    """Centralized backend configuration loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=str(BACKEND_ROOT / ".env"),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    APP_NAME: str = "DocuMind AI"
    APP_ENV: str = "development"
    DEBUG: bool = False
    API_PREFIX: str = "/api"
    FRONTEND_URL: str = "http://localhost:8443"
    CORS_ORIGINS: str = "http://localhost:8443,http://localhost:5173"

    DATABASE_URL: str = "sqlite:///./data/documind.db"

    JWT_SECRET_KEY: str = "change-this-in-production-min-32-bytes-secret"
    JWT_ALGORITHM: str = "HS256"
    JWT_ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    PASSWORD_RESET_TOKEN_EXPIRE_MINUTES: int = 30
    INVITATION_TOKEN_EXPIRE_HOURS: int = 72

    BOOTSTRAP_SUPER_ADMIN_EMAIL: str = ""
    BOOTSTRAP_SUPER_ADMIN_PASSWORD: str = ""
    BOOTSTRAP_SUPER_ADMIN_NAME: str = "System Administrator"

    STORAGE_DIR: str = "./storage/documents"
    FAISS_DIR: str = "./storage/faiss"
    MAX_FILE_SIZE_MB: int = 25
    MAX_ORG_STORAGE_MB: int = 2048

    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-3.5-flash-lite"
    GEMINI_EMBEDDING_MODEL: str = "gemini-embedding-001"
    EMBEDDING_FALLBACK_LOCAL: bool = False

    SMTP_HOST: str = "smtp.gmail.com"
    SMTP_PORT: int = 587
    SMTP_USE_TLS: bool = True
    SMTP_USER: str = ""
    SMTP_APP_PASSWORD: str = ""
    SMTP_FROM_NAME: str = "DocuMind AI"
    SMTP_FROM_EMAIL: str = ""

    TESSERACT_CMD: str = ""

    @field_validator("DATABASE_URL")
    @classmethod
    def ensure_sqlite_parent_dir(cls, value: str) -> str:
        if value.startswith("sqlite:///"):
            raw_path = value.removeprefix("sqlite:///")
            if raw_path != ":memory:":
                p = Path(raw_path)
                if not p.is_absolute():
                    p = (BACKEND_ROOT / p).resolve()
                p.parent.mkdir(parents=True, exist_ok=True)
                return f"sqlite:///{p.as_posix()}"
        return value

    @property
    def cors_origin_list(self) -> List[str]:
        return [o.strip() for o in self.CORS_ORIGINS.split(",") if o.strip()]

    @property
    def storage_path(self) -> Path:
        p = Path(self.STORAGE_DIR)
        if not p.is_absolute():
            p = (BACKEND_ROOT / p).resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def faiss_path(self) -> Path:
        p = Path(self.FAISS_DIR)
        if not p.is_absolute():
            p = (BACKEND_ROOT / p).resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p

    @property
    def max_file_size_bytes(self) -> int:
        return self.MAX_FILE_SIZE_MB * 1024 * 1024

    @property
    def smtp_configured(self) -> bool:
        return bool(self.SMTP_HOST and self.SMTP_USER and self.SMTP_APP_PASSWORD)


@lru_cache
def get_settings() -> Settings:
    return Settings()
