import hashlib
import math
import re
from typing import List, Optional

import numpy as np

from app.core.config import get_settings
from app.core.exceptions import AppError

settings = get_settings()

LOCAL_EMBEDDING_DIM = 384
_TOKEN_RE = re.compile(r"\w+", re.UNICODE)


def _normalize(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm <= 1e-12:
        return vec.astype(np.float32)
    return (vec / norm).astype(np.float32)


def _local_multilingual_hash_embed(text: str, dim: int = LOCAL_EMBEDDING_DIM) -> List[float]:
    """Deterministic L2-normalized character n-gram + token hash embedding for offline dev/testing."""
    vec = np.zeros(dim, dtype=np.float32)
    lowered = text.lower().strip()
    if not lowered:
        return vec.tolist()

    tokens = _TOKEN_RE.findall(lowered)
    for tok in tokens:
        digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "little") % dim
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign * (1.0 + math.log1p(len(tok)))

    # Character 3-grams capture English, Hindi, and Gujarati morphology
    padded = f" {lowered} "
    for i in range(max(0, len(padded) - 2)):
        gram = padded[i : i + 3]
        digest = hashlib.blake2b(gram.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "little") % dim
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign * 0.4

    return _normalize(vec).tolist()


class EmbeddingProvider:
    """Centralized embedding provider supporting Google Gemini embeddings and configurable fallback."""

    def __init__(self, model_name: Optional[str] = None) -> None:
        self.model_name = model_name or settings.GEMINI_EMBEDDING_MODEL

    def active_provider_name(self) -> str:
        if settings.GEMINI_API_KEY and settings.GEMINI_API_KEY != "your-google-gemini-api-key":
            return f"gemini:{self.model_name}"
        if settings.EMBEDDING_FALLBACK_LOCAL:
            return "local-hash-fallback"
        raise AppError(
            "GEMINI_API_KEY is not configured for embeddings.",
            status_code=503,
            code="embedding_not_configured",
        )

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        if not texts:
            return []
        if settings.GEMINI_API_KEY and settings.GEMINI_API_KEY != "your-google-gemini-api-key":
            from langchain_google_genai import GoogleGenerativeAIEmbeddings

            client = GoogleGenerativeAIEmbeddings(
                model=self.model_name,
                google_api_key=settings.GEMINI_API_KEY,
            )
            vectors = client.embed_documents(texts)
            return [_normalize(np.array(v, dtype=np.float32)).tolist() for v in vectors]

        if settings.EMBEDDING_FALLBACK_LOCAL:
            return [_local_multilingual_hash_embed(t) for t in texts]

        raise AppError(
            "GEMINI_API_KEY is required to generate document embeddings.",
            status_code=503,
            code="embedding_not_configured",
        )

    def embed_query(self, text: str) -> List[float]:
        if settings.GEMINI_API_KEY and settings.GEMINI_API_KEY != "your-google-gemini-api-key":
            from langchain_google_genai import GoogleGenerativeAIEmbeddings

            client = GoogleGenerativeAIEmbeddings(
                model=self.model_name,
                google_api_key=settings.GEMINI_API_KEY,
            )
            vec = client.embed_query(text)
            return _normalize(np.array(vec, dtype=np.float32)).tolist()

        if settings.EMBEDDING_FALLBACK_LOCAL:
            return _local_multilingual_hash_embed(text)

        raise AppError(
            "GEMINI_API_KEY is required to embed search queries.",
            status_code=503,
            code="embedding_not_configured",
        )
