import json
import threading
from pathlib import Path
from typing import Dict, List, Tuple
from uuid import UUID

import faiss
import numpy as np

from app.core.config import get_settings

settings = get_settings()


class OrgFaissStore:
    """Organization-isolated persistent FAISS index with synchronized vector-to-chunk IDs."""

    _locks: Dict[str, threading.RLock] = {}
    _locks_guard = threading.Lock()

    @classmethod
    def _get_lock(cls, org_id: UUID) -> threading.RLock:
        key = str(org_id)
        with cls._locks_guard:
            if key not in cls._locks:
                cls._locks[key] = threading.RLock()
            return cls._locks[key]

    @classmethod
    def _org_dir(cls, org_id: UUID) -> Path:
        p = (settings.faiss_path / str(org_id)).resolve()
        p.mkdir(parents=True, exist_ok=True)
        return p

    @classmethod
    def _index_path(cls, org_id: UUID) -> Path:
        return cls._org_dir(org_id) / "index.faiss"

    @classmethod
    def _meta_path(cls, org_id: UUID) -> Path:
        return cls._org_dir(org_id) / "metadata.json"

    @classmethod
    def _load_meta(cls, org_id: UUID) -> dict:
        meta_path = cls._meta_path(org_id)
        if meta_path.is_file():
            return json.loads(meta_path.read_text(encoding="utf-8"))
        return {"next_id": 1, "dimension": 0, "provider": "", "vector_to_chunk": {}}

    @classmethod
    def _save_meta(cls, org_id: UUID, meta: dict) -> None:
        cls._meta_path(org_id).write_text(json.dumps(meta, indent=2), encoding="utf-8")

    @classmethod
    def _create_empty_index(cls, dim: int) -> faiss.IndexIDMap2:
        base = faiss.IndexFlatIP(dim)
        return faiss.IndexIDMap2(base)

    @classmethod
    def _load_index(cls, org_id: UUID, dim: int, provider: str) -> Tuple[faiss.IndexIDMap2, dict]:
        meta = cls._load_meta(org_id)
        idx_path = cls._index_path(org_id)
        if idx_path.is_file() and meta.get("dimension") == dim and meta.get("provider") == provider:
            index = faiss.read_index(str(idx_path))
            return index, meta
        # Initialize fresh index if missing or embedding dimension/provider changed
        meta = {"next_id": 1, "dimension": dim, "provider": provider, "vector_to_chunk": {}}
        return cls._create_empty_index(dim), meta

    @classmethod
    def add_vectors(
        cls,
        org_id: UUID,
        chunk_ids: List[UUID],
        vectors: List[List[float]],
        provider: str,
    ) -> List[int]:
        if not chunk_ids or not vectors:
            return []
        lock = cls._get_lock(org_id)
        with lock:
            arr = np.array(vectors, dtype=np.float32)
            dim = int(arr.shape[1])
            index, meta = cls._load_index(org_id, dim, provider)
            start_id = int(meta.get("next_id", 1))
            assigned_ids = list(range(start_id, start_id + len(chunk_ids)))
            id_arr = np.array(assigned_ids, dtype=np.int64)
            index.add_with_ids(arr, id_arr)
            meta["next_id"] = start_id + len(chunk_ids)
            meta["dimension"] = dim
            meta["provider"] = provider
            vmap = meta.setdefault("vector_to_chunk", {})
            for vid, cid in zip(assigned_ids, chunk_ids):
                vmap[str(vid)] = str(cid)

            faiss.write_index(index, str(cls._index_path(org_id)))
            cls._save_meta(org_id, meta)
            return assigned_ids

    @classmethod
    def remove_vectors(cls, org_id: UUID, vector_ids: List[int]) -> None:
        if not vector_ids:
            return
        lock = cls._get_lock(org_id)
        with lock:
            idx_path = cls._index_path(org_id)
            if not idx_path.is_file():
                return
            meta = cls._load_meta(org_id)
            index = faiss.read_index(str(idx_path))
            id_arr = np.array([int(v) for v in vector_ids], dtype=np.int64)
            try:
                index.remove_ids(id_arr)
            except Exception:
                pass
            vmap = meta.get("vector_to_chunk", {})
            for vid in vector_ids:
                vmap.pop(str(vid), None)
            faiss.write_index(index, str(idx_path))
            cls._save_meta(org_id, meta)

    @classmethod
    def clear_org_index(cls, org_id: UUID) -> None:
        lock = cls._get_lock(org_id)
        with lock:
            cls._index_path(org_id).unlink(missing_ok=True)
            cls._meta_path(org_id).unlink(missing_ok=True)

    @classmethod
    def search(
        cls,
        org_id: UUID,
        query_vector: List[float],
        provider: str,
        top_k: int = 10,
    ) -> List[Tuple[str, float]]:
        """Search ONLY the specified organization's FAISS index, returning (chunk_id, score)."""
        lock = cls._get_lock(org_id)
        with lock:
            idx_path = cls._index_path(org_id)
            if not idx_path.is_file():
                return []
            meta = cls._load_meta(org_id)
            if meta.get("dimension") != len(query_vector) or meta.get("provider") != provider:
                return []
            index = faiss.read_index(str(idx_path))
            if index.ntotal == 0:
                return []

            k = min(max(top_k, 1), int(index.ntotal))
            q_arr = np.array([query_vector], dtype=np.float32)
            scores, ids = index.search(q_arr, k)
            vmap = meta.get("vector_to_chunk", {})
            results: List[Tuple[str, float]] = []
            for vid, score in zip(ids[0], scores[0]):
                if vid == -1:
                    continue
                chunk_id = vmap.get(str(int(vid)))
                if chunk_id:
                    results.append((chunk_id, float(score)))
            return results
