from dataclasses import dataclass
from typing import List, Optional

from langchain_text_splitters import RecursiveCharacterTextSplitter

from app.services.parsing_service import ExtractedSegment


@dataclass
class TextChunk:
    chunk_index: int
    chunk_code: str
    content: str
    token_count: int
    page_number: Optional[int] = None
    section: Optional[str] = None
    sheet_name: Optional[str] = None
    slide_number: Optional[int] = None


# Structure-aware recursive splitting preserves page/slide/sheet/section boundaries
# from parsed segments while handling English, Hindi (। sentence boundary), and Gujarati.
_SPLITTER = RecursiveCharacterTextSplitter(
    chunk_size=1000,
    chunk_overlap=180,
    length_function=len,
    separators=["\n\n", "\n", "। ", ". ", "? ", "! ", "; ", ", ", " ", ""],
)


def estimate_tokens(text: str) -> int:
    """Estimate token count roughly across Latin and Indic scripts."""
    return max(1, len(text) // 4)


def chunk_segments(segments: List[ExtractedSegment]) -> List[TextChunk]:
    """Split extracted document segments into overlapping chunks with full source metadata."""
    chunks: List[TextChunk] = []
    idx = 0
    for seg in segments:
        if not seg.text or not seg.text.strip():
            continue
        pieces = _SPLITTER.split_text(seg.text.strip())
        for piece in pieces:
            cleaned = piece.strip()
            if not cleaned:
                continue
            idx += 1
            chunks.append(
                TextChunk(
                    chunk_index=idx - 1,
                    chunk_code=f"CHUNK_{idx:03d}",
                    content=cleaned,
                    token_count=estimate_tokens(cleaned),
                    page_number=seg.page_number,
                    section=seg.section,
                    sheet_name=seg.sheet_name,
                    slide_number=seg.slide_number,
                )
            )
    return chunks
