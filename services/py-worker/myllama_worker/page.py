"""Web pages to Markdown (the page pipeline's HTML step): trafilatura keeps the main text with its
headings, lists and tables, and drops menus, footers, cookie banners and comments.

The page is fetched by the myllama server (with its address checks); this only reads the HTML it is
given and fetches nothing.
"""
from __future__ import annotations

from typing import Any


def available() -> str | None:
    try:
        import trafilatura

        return f"trafilatura {trafilatura.__version__}"
    except Exception:  # not installed
        return None


def extract(html: str, url: str | None = None) -> dict[str, Any]:
    import trafilatura

    if not html.strip():
        raise ValueError("empty page")
    markdown = trafilatura.extract(
        html,
        url=url,
        output_format="markdown",
        include_tables=True,
        include_formatting=True,
        include_links=False,
        include_images=False,
        include_comments=False,
        favor_recall=True,
        with_metadata=False,
    )
    meta = trafilatura.extract_metadata(html, default_url=url)
    return {
        "markdown": (markdown or "").strip(),
        "title": (meta.title if meta and meta.title else None),
        "date": (meta.date if meta and meta.date else None),
        "extractor": available() or "trafilatura",
    }
