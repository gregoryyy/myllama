"""PDF engine for the worker: PyMuPDF (pymupdf4llm), plugged in by the pymupdf extension.

PyMuPDF is AGPL-3.0, so it isn't a dependency of myllama; pdfplumber is the built-in engine. The
extension (`just extension add pymupdf`) has the worker install pymupdf4llm (`uv run --with`) and load
this file (MYLLAMA_PDF_MODULE). PyMuPDF's license then applies to that installation.
"""
from __future__ import annotations

import pathlib
from typing import Any

from myllama_worker.extract import HAVE_OCR, _count_tables, _ocr_image, _quality


NAME = "pymupdf"


def version() -> str:
    import pymupdf

    return f"pymupdf4llm {pymupdf.__version__}"


def extract_pdf(path: pathlib.Path) -> dict[str, Any]:
    import pymupdf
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
                from PIL import Image  # pillow comes with ocrmac

                pix = doc[i].get_pixmap(dpi=200)
                text = _ocr_image(Image.frombytes("RGB", (pix.width, pix.height), pix.samples))
                ocr_pages.append(i + 1)
            except Exception:
                pass
        pages_out.append(f"<!-- page {i + 1} -->\n\n{text.strip()}")
    return {
        "markdown": "\n\n".join(pages_out).strip() + "\n",
        "pages": doc.page_count,
        "tables": tables or _count_tables(pages_out),
        "title": meta.get("title") or None,
        "author": meta.get("author") or None,
        "quality": _quality(ocr_pages, doc.page_count),
        "ocrPages": ocr_pages,
        "extractor": "pymupdf4llm",
    }
