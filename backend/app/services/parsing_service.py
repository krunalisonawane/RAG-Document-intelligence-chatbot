import csv
import io
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional

from bs4 import BeautifulSoup

from app.core.config import get_settings

settings = get_settings()


@dataclass
class ExtractedSegment:
    """Represents a logical section/page/sheet/slide extracted from a document."""

    text: str
    page_number: Optional[int] = None
    section: Optional[str] = None
    sheet_name: Optional[str] = None
    slide_number: Optional[int] = None


@dataclass
class ParsedDocument:
    segments: List[ExtractedSegment]
    full_text: str
    page_count: int
    ocr_used: bool = False


def clean_text(raw: str) -> str:
    """Normalize whitespace while preserving paragraph and heading boundaries."""
    text = raw.replace("\r\n", "\n").replace("\r", "\n").replace("\x00", "")
    lines = [re.sub(r"[ \t]+", " ", line).strip() for line in text.split("\n")]
    cleaned = "\n".join(lines)
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned.strip()


def _ocr_image_bytes(image_bytes: bytes) -> str:
    import pytesseract
    from PIL import Image

    if settings.TESSERACT_CMD:
        pytesseract.pytesseract.tesseract_cmd = settings.TESSERACT_CMD

    with Image.open(io.BytesIO(image_bytes)) as img:
        # Support English, Hindi, and Gujarati if language packs exist; fallback to eng
        for lang in ("eng+hin+guj", "eng"):
            try:
                return clean_text(pytesseract.image_to_string(img, lang=lang))
            except Exception:
                continue
    return ""


def parse_document(file_path: Path, ext: str) -> ParsedDocument:
    """Extract structured text and location metadata from supported enterprise file formats."""
    ext = ext.lower()
    segments: List[ExtractedSegment] = []
    ocr_used = False
    page_count = 1

    if ext == ".pdf":
        import fitz  # PyMuPDF

        doc = fitz.open(str(file_path))
        try:
            page_count = max(len(doc), 1)
            for idx, page in enumerate(doc, start=1):
                txt = clean_text(page.get_text("text") or "")
                if not txt:
                    try:
                        pix = page.get_pixmap(dpi=200)
                        ocr_txt = _ocr_image_bytes(pix.tobytes("png"))
                        if ocr_txt:
                            txt = ocr_txt
                            ocr_used = True
                    except Exception:
                        pass
                if txt:
                    first_line = txt.split("\n", 1)[0][:120]
                    segments.append(
                        ExtractedSegment(
                            text=txt,
                            page_number=idx,
                            section=first_line or f"Page {idx}",
                        )
                    )
        finally:
            doc.close()

    elif ext == ".docx":
        from docx import Document as DocxDocument

        doc = DocxDocument(str(file_path))
        current_section = "Document Body"
        buffer: List[str] = []
        for para in doc.paragraphs:
            txt = clean_text(para.text)
            if not txt:
                continue
            style_name = (para.style.name or "").lower() if para.style else ""
            if "heading" in style_name:
                if buffer:
                    segments.append(ExtractedSegment(text="\n".join(buffer), section=current_section))
                    buffer = []
                current_section = txt[:140]
            buffer.append(txt)
        for t_idx, table in enumerate(doc.tables, start=1):
            rows_txt = [
                " | ".join(clean_text(cell.text) for cell in row.cells)
                for row in table.rows
            ]
            table_str = "\n".join(r for r in rows_txt if r.strip())
            if table_str:
                segments.append(ExtractedSegment(text=table_str, section=f"Table {t_idx}"))
        if buffer:
            segments.append(ExtractedSegment(text="\n".join(buffer), section=current_section))
        page_count = max(1, len(segments))

    elif ext in {".txt", ".md", ".markdown"}:
        raw = file_path.read_text(encoding="utf-8", errors="replace")
        if ext in {".md", ".markdown"}:
            current_heading = "Overview"
            buf: List[str] = []
            for line in raw.splitlines():
                if line.lstrip().startswith("#"):
                    if buf:
                        txt = clean_text("\n".join(buf))
                        if txt:
                            segments.append(ExtractedSegment(text=txt, section=current_heading))
                        buf = []
                    current_heading = line.lstrip("# ").strip()[:140] or "Section"
                else:
                    buf.append(line)
            if buf:
                txt = clean_text("\n".join(buf))
                if txt:
                    segments.append(ExtractedSegment(text=txt, section=current_heading))
        else:
            txt = clean_text(raw)
            if txt:
                segments.append(ExtractedSegment(text=txt, page_number=1, section="Text Content"))
        page_count = max(1, len(segments))

    elif ext == ".csv":
        raw = file_path.read_text(encoding="utf-8", errors="replace")
        reader = csv.reader(io.StringIO(raw))
        rows = [row for row in reader if any(cell.strip() for cell in row)]
        if rows:
            headers = rows[0]
            lines = [" | ".join(headers)]
            for row in rows[1:]:
                lines.append(" | ".join(row))
            segments.append(ExtractedSegment(text=clean_text("\n".join(lines)), sheet_name="CSV"))
        page_count = 1

    elif ext == ".xlsx":
        import openpyxl

        wb = openpyxl.load_workbook(str(file_path), data_only=True, read_only=True)
        try:
            page_count = max(len(wb.sheetnames), 1)
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                rows_out: List[str] = []
                for row in ws.iter_rows(values_only=True):
                    vals = [str(v).strip() if v is not None else "" for v in row]
                    if any(vals):
                        rows_out.append(" | ".join(vals))
                if rows_out:
                    segments.append(
                        ExtractedSegment(
                            text=clean_text("\n".join(rows_out)),
                            sheet_name=sheet_name,
                            section=sheet_name,
                        )
                    )
        finally:
            wb.close()

    elif ext == ".pptx":
        from pptx import Presentation

        prs = Presentation(str(file_path))
        page_count = max(len(prs.slides), 1)
        for idx, slide in enumerate(prs.slides, start=1):
            parts: List[str] = []
            title_text: Optional[str] = None
            if slide.shapes.title and slide.shapes.title.text:
                title_text = clean_text(slide.shapes.title.text)
            for shape in slide.shapes:
                if getattr(shape, "has_text_frame", False) and shape.text_frame:
                    t = clean_text(shape.text_frame.text)
                    if t:
                        parts.append(t)
                if getattr(shape, "has_table", False) and shape.table:
                    for row in shape.table.rows:
                        row_t = " | ".join(clean_text(c.text) for c in row.cells)
                        if row_t.strip():
                            parts.append(row_t)
            if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
                notes = clean_text(slide.notes_slide.notes_text_frame.text)
                if notes:
                    parts.append(f"Speaker Notes: {notes}")
            joined = clean_text("\n".join(parts))
            if joined:
                segments.append(
                    ExtractedSegment(
                        text=joined,
                        slide_number=idx,
                        section=title_text or f"Slide {idx}",
                    )
                )

    elif ext in {".html", ".htm"}:
        raw = file_path.read_text(encoding="utf-8", errors="replace")
        soup = BeautifulSoup(raw, "lxml")
        for tag in soup(["script", "style", "noscript"]):
            tag.decompose()
        title = soup.title.string.strip() if soup.title and soup.title.string else "HTML Document"
        txt = clean_text(soup.get_text("\n"))
        if txt:
            segments.append(ExtractedSegment(text=txt, section=title[:140]))
        page_count = 1

    elif ext == ".json":
        raw = file_path.read_text(encoding="utf-8", errors="replace")
        parsed = json.loads(raw)
        pretty = json.dumps(parsed, indent=2, ensure_ascii=False)
        segments.append(ExtractedSegment(text=clean_text(pretty), section="JSON Payload"))
        page_count = 1

    elif ext in {".png", ".jpg", ".jpeg", ".webp", ".tiff", ".bmp"}:
        txt = _ocr_image_bytes(file_path.read_bytes())
        ocr_used = True
        if txt:
            segments.append(ExtractedSegment(text=txt, page_number=1, section="OCR Extracted Image"))
        page_count = 1

    else:
        raise ValueError(f"Unsupported file format: {ext}")

    full_text = "\n\n".join(seg.text for seg in segments if seg.text)
    return ParsedDocument(
        segments=segments,
        full_text=full_text,
        page_count=page_count,
        ocr_used=ocr_used,
    )
