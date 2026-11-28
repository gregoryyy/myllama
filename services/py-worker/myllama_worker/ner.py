"""Name detection with GLiNER (optional: `uv run --extra ner`), for masking names in chats.

The model is loaded on first use (Hugging Face downloads it once into its cache). Labels are plain
words ("person", "organization", "location"), so no training is needed.
"""
from __future__ import annotations

import os
from typing import Any

MODEL = os.environ.get("MYLLAMA_NER_MODEL", "urchade/gliner_multi-v2.1")

try:
    import gliner  # noqa: F401

    HAVE_NER = True
except ImportError:  # the "ner" extra isn't installed
    HAVE_NER = False

_model: Any = None


def available() -> str | None:
    return f"GLiNER ({MODEL})" if HAVE_NER else None


def _load() -> Any:
    global _model
    if _model is None:
        from gliner import GLiNER

        _model = GLiNER.from_pretrained(MODEL)
    return _model


def find(text: str, labels: list[str], threshold: float = 0.5) -> list[dict[str, Any]]:
    if not HAVE_NER:
        raise ValueError("GLiNER isn't installed (the worker runs without the ner extra)")
    model = _load()
    out: list[dict[str, Any]] = []
    # GLiNER reads about 384 words at a time: go paragraph by paragraph, joining short ones
    chunk = ""
    parts: list[str] = []
    for para in text.split("\n"):
        if len(chunk) + len(para) > 1500 and chunk:
            parts.append(chunk)
            chunk = ""
        chunk += para + "\n"
    if chunk.strip():
        parts.append(chunk)
    for part in parts:
        for e in model.predict_entities(part, labels, threshold=threshold):
            out.append({"text": e["text"], "label": e["label"], "score": float(e["score"])})
    return out
