"""Document → markdown with page markers and tables (DESIGN.md §5.1).

PDF: pymupdf4llm (text layer, tables as markdown tables); pages without a text layer are read with
macOS text recognition (ocrmac) when available. Office and HTML: markitdown.
"""
from __future__ import annotations

import pathlib
import re
import time
from typing import Any

import pymupdf

try:  # optional: Apple Vision OCR for scanned pages
    from ocrmac import ocrmac  # type: ignore

    HAVE_OCR = True
except Exception:  # pragma: no cover - not on macOS or not installed
    HAVE_OCR = False

PDF = {".pdf"}
OFFICE = {".docx", ".pptx", ".xlsx", ".xls", ".html", ".htm", ".epub", ".rtf", ".odt"}


def capabilities() -> dict[str, Any]:
    import pymupdf4llm  # noqa: F401
    import markitdown  # noqa: F401

    return {
        "pdf": f"pymupdf4llm {pymupdf.__version__}",
        "office": "markitdown",
        "ocr": "ocrmac (Apple Vision)" if HAVE_OCR else None,
        "extensions": sorted(PDF | OFFICE),
    }


def _ocr_page(page: "pymupdf.Page") -> str:
    pix = page.get_pixmap(dpi=200)
    from PIL import Image  # pillow comes with ocrmac

    img = Image.frombytes("RGB", (pix.width, pix.height), pix.samples)
    found = ocrmac.OCR(img, recognition_level="accurate").recognize()
    return _rows(found)


def _rows(found: list) -> str:
    """OCR boxes → lines: boxes whose vertical centres are close form one row (table rows stay
    together), read left to right; cells are separated by " | " when a row has big gaps."""
    # (text, confidence, (x, y, w, h)) with y measured from the bottom, all normalised to 0..1
    boxes = sorted(found, key=lambda r: -(r[2][1] + r[2][3] / 2))
    rows: list[list] = []
    for b in boxes:
        cy, h = b[2][1] + b[2][3] / 2, b[2][3]
        if rows:
            last = rows[-1]
            lcy = sum(x[2][1] + x[2][3] / 2 for x in last) / len(last)
            if abs(lcy - cy) < max(h, last[0][2][3]) * 0.6:
                last.append(b)
                continue
        rows.append([b])
    out = []
    for row in rows:
        row.sort(key=lambda r: r[2][0])
        parts = [row[0][0]]
        for prev, cur in zip(row, row[1:]):
            gap = cur[2][0] - (prev[2][0] + prev[2][2])
            parts.append(" | " if gap > 0.03 else " ")
            parts.append(cur[0])
        out.append("".join(parts))
    return "\n".join(out)


def extract_pdf(path: pathlib.Path) -> dict[str, Any]:
    import pymupdf4llm

    doc = pymupdf.open(path)
    meta = doc.metadata or {}
    pages_out: list[str] = []
    ocr_pages: list[int] = []
    tables = 0
    chunks = pymupdf4llm.to_markdown(doc, page_chunks=True, show_progress=False)
    for i, chunk in enumerate(chunks):
        text = (chunk.get("text") if isinstance(chunk, dict) else str(chunk)) or ""
        tables += len(chunk.get("tables") or []) if isinstance(chunk, dict) else 0
        if len(text.strip()) < 20 and HAVE_OCR:
            # no text layer: a scanned page
            try:
                text = _ocr_page(doc[i])
                ocr_pages.append(i + 1)
            except Exception:
                pass
        pages_out.append(f"<!-- page {i + 1} -->\n\n{text.strip()}")
    return {
        "markdown": "\n\n".join(pages_out).strip() + "\n",
        "pages": doc.page_count,
        "tables": tables or len(re.findall(r"^\|.*\|\s*\n\|[\s:|-]+\|", "\n".join(pages_out), re.M)),
        "title": meta.get("title") or None,
        "author": meta.get("author") or None,
        "quality": "ocr" if ocr_pages and len(ocr_pages) == doc.page_count else "mixed" if ocr_pages else "text",
        "ocrPages": ocr_pages,
        "extractor": "pymupdf4llm",
    }


def extract_office(path: pathlib.Path) -> dict[str, Any]:
    from markitdown import MarkItDown

    result = MarkItDown(enable_plugins=False).convert(str(path))
    md = result.text_content or ""
    return {
        "markdown": md.strip() + "\n",
        "pages": None,
        "tables": len(re.findall(r"^\|.*\|\s*\n\|[\s:|-]+\|", md, re.M)),
        "title": getattr(result, "title", None),
        "author": None,
        "quality": "text",
        "ocrPages": [],
        "extractor": "markitdown",
    }


def extract(path: str) -> dict[str, Any]:
    p = pathlib.Path(path)
    if not p.is_file():
        raise FileNotFoundError(path)
    started = time.perf_counter()
    ext = p.suffix.lower()
    if ext in PDF:
        out = extract_pdf(p)
    elif ext in OFFICE:
        out = extract_office(p)
    else:
        raise ValueError(f"unsupported file type {ext or '(none)'}")
    out["ms"] = round((time.perf_counter() - started) * 1000)
    return out
