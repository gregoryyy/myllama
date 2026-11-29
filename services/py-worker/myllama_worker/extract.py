"""Document → markdown with page markers and tables (DESIGN.md §5.1).

PDF: pdfplumber (MIT), with pypdfium2 (Apache-2.0/BSD) to render scanned pages. An extension can plug
in another engine: it names a module file in MYLLAMA_PDF_MODULE whose `extract_pdf(path)` is used
instead (extensions/optional/pymupdf).
Pages without a text layer are read with macOS text recognition (ocrmac) when available.
Office and HTML: markitdown.
"""
from __future__ import annotations

import importlib.util
import os
import pathlib
import re
import statistics
import time
from typing import Any

try:  # optional: Apple Vision OCR for scanned pages
    from ocrmac import ocrmac  # type: ignore

    HAVE_OCR = True
except Exception:  # pragma: no cover - not on macOS or not installed
    HAVE_OCR = False

PDF = {".pdf"}
OFFICE = {".docx", ".pptx", ".xlsx", ".xls", ".html", ".htm", ".epub", ".rtf", ".odt"}


def _pdf_plugin() -> Any:
    """The PDF engine an extension plugged in (MYLLAMA_PDF_MODULE), loaded once, or None."""
    global _PLUGIN
    path = os.environ.get("MYLLAMA_PDF_MODULE")
    if not path:
        return None
    if _PLUGIN is None:
        spec = importlib.util.spec_from_file_location("myllama_pdf_plugin", path)
        if not spec or not spec.loader:
            raise RuntimeError(f"can't load the PDF engine {path}")
        _PLUGIN = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_PLUGIN)
    return _PLUGIN


_PLUGIN: Any = None


def pdf_engine() -> str:
    plugin = _pdf_plugin()
    return getattr(plugin, "NAME", "plugin") if plugin else "pdfplumber"


def capabilities() -> dict[str, Any]:
    import markitdown  # noqa: F401

    plugin = _pdf_plugin()
    if plugin:
        pdf = plugin.version()
    else:
        import pdfplumber

        pdf = f"pdfplumber {pdfplumber.__version__}"
    return {
        "pdf": pdf,
        "pdfEngine": pdf_engine(),
        "office": "markitdown",
        "ocr": "ocrmac (Apple Vision)" if HAVE_OCR else None,
        "extensions": sorted(PDF | OFFICE),
    }


def _ocr_image(img: Any) -> str:
    return _rows(ocrmac.OCR(img, recognition_level="accurate").recognize())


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


def _count_tables(pages_out: list[str]) -> int:
    return len(re.findall(r"^\|.*\|\s*\n\|[\s:|-]+\|", "\n".join(pages_out), re.M))


def _quality(ocr_pages: list[int], n: int) -> str:
    return "ocr" if ocr_pages and len(ocr_pages) == n else "mixed" if ocr_pages else "text"


def extract_pdf(path: pathlib.Path) -> dict[str, Any]:
    plugin = _pdf_plugin()
    return plugin.extract_pdf(path) if plugin else extract_pdf_pdfplumber(path)


def _md_table(rows: list[list[Any]]) -> str:
    rows = [[re.sub(r"\s+", " ", str(c or "")).strip() for c in r] for r in rows if r and any(c not in (None, "") for c in r)]
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    cell = lambda s: s.replace("|", "\\|")
    lines = ["| " + " | ".join(cell(c) for c in rows[0]) + " |", "|" + "---|" * width]
    lines += ["| " + " | ".join(cell(c) for c in r) + " |" for r in rows[1:]]
    return "\n".join(lines)


def _page_markdown(page: Any) -> tuple[str, int]:
    """One page: text lines (larger type as headings) and tables in reading order, top to bottom."""
    # a "table" of one column or one row is ruled lines around text (code blocks, underlined
    # headings, page frames), not a table: its text stays in the flow
    tables = []
    for t in page.find_tables():
        rows = t.extract()
        if len(rows) >= 2 and max((len([c for c in r if c not in (None, "")]) for r in rows), default=0) >= 2:
            tables.append((t, rows))
    boxes = [t.bbox for t, _ in tables]

    def outside(obj: dict) -> bool:
        x, y = (obj["x0"] + obj["x1"]) / 2, (obj["top"] + obj["bottom"]) / 2
        return not any(b[0] <= x <= b[2] and b[1] <= y <= b[3] for b in boxes)

    words = page.filter(lambda o: o.get("object_type") != "char" or outside(o)).extract_words(extra_attrs=["size"], keep_blank_chars=False, use_text_flow=True)
    lines: list[dict] = []
    for w in words:
        if lines and abs(lines[-1]["top"] - w["top"]) < 3:
            lines[-1]["words"].append(w)
        else:
            lines.append({"top": w["top"], "words": [w]})
    sizes = [w["size"] for w in words]
    body = statistics.median(sizes) if sizes else 0
    blocks: list[tuple[float, str]] = []
    for ln in lines:
        text = " ".join(w["text"] for w in ln["words"]).strip()
        size = max(w["size"] for w in ln["words"])
        if body and size >= body * 1.5 and len(text) < 120:
            text = "# " + text
        elif body and size >= body * 1.2 and len(text) < 120:
            text = "## " + text
        blocks.append((ln["top"], text))
    for t, rows in tables:
        md = _md_table(rows)
        if md:
            blocks.append((t.bbox[1], "\n" + md + "\n"))
    blocks.sort(key=lambda b: b[0])
    out: list[str] = []
    for _, text in blocks:
        # a heading or a table starts its own paragraph
        out.append(("\n" + text) if text.startswith("#") and out else text)
    return "\n".join(out).strip(), len(tables)


def extract_pdf_pdfplumber(path: pathlib.Path) -> dict[str, Any]:
    import pdfplumber

    pages_out: list[str] = []
    ocr_pages: list[int] = []
    tables = 0
    with pdfplumber.open(path) as pdf:
        meta = pdf.metadata or {}
        n = len(pdf.pages)
        for i, page in enumerate(pdf.pages):
            text, found = _page_markdown(page)
            tables += found
            if len(text.strip()) < 20 and HAVE_OCR:
                try:
                    import pypdfium2 as pdfium

                    img = pdfium.PdfDocument(str(path))[i].render(scale=200 / 72).to_pil()
                    text = _ocr_image(img)
                    ocr_pages.append(i + 1)
                except Exception:
                    pass
            pages_out.append(f"<!-- page {i + 1} -->\n\n{text.strip()}")
    return {
        "markdown": "\n\n".join(pages_out).strip() + "\n",
        "pages": n,
        "tables": tables or _count_tables(pages_out),
        "title": meta.get("Title") or None,
        "author": meta.get("Author") or None,
        "quality": _quality(ocr_pages, n),
        "ocrPages": ocr_pages,
        "extractor": "pdfplumber",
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
