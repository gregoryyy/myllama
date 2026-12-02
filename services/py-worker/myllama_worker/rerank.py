"""Reranking library hits with a cross-encoder (ROAD.md M31; optional: `uv run --extra rerank`).

The search fuses keyword and meaning ranks (reciprocal rank fusion); a cross-encoder then reads the
question with each candidate passage and scores how well the passage answers it. Models load on first
use (Hugging Face downloads them once into its cache) and stay loaded, in half precision on the GPU.
Both offered models are multilingual and Apache-2.0:
  cross-encoder/mmarco-mMiniLMv2-L12-H384-v1  471 MB, the default: ~0.7 s for 30 passages
  BAAI/bge-reranker-v2-m3                     2.27 GB: ~3 s, about as good on the eval
A passage (~800 tokens) is longer than what a cross-encoder reads (512), so it is read in overlapping
windows of 220 words, each with the passage's title and heading, and scores its best window: on the
M31 eval that raised the right sections in the top five from 80% (cut at 512 tokens) to 90-93%.
"""
from __future__ import annotations

import time
from typing import Any

try:
    import sentence_transformers  # noqa: F401

    HAVE_RERANK = True
except ImportError:  # the "rerank" extra isn't installed
    HAVE_RERANK = False

DEFAULT = "cross-encoder/mmarco-mMiniLMv2-L12-H384-v1"
MAX_LENGTH = 512
WINDOW_WORDS = 220
WINDOW_STEP = 170
_models: dict[str, Any] = {}


def available() -> str | None:
    return "sentence-transformers cross-encoders" if HAVE_RERANK else None


def _load(name: str) -> Any:
    if name not in _models:
        import torch
        from sentence_transformers import CrossEncoder

        # half precision on a GPU (Apple's MPS or CUDA): three times faster, the same order on the eval
        gpu = torch.backends.mps.is_available() or torch.cuda.is_available()
        kw = {"model_kwargs": {"torch_dtype": torch.float16}} if gpu else {}
        _models[name] = CrossEncoder(name, max_length=MAX_LENGTH, **kw)
    return _models[name]


def windows(text: str) -> list[str]:
    """Overlapping windows of a passage's words (one window for a short passage)."""
    w = text.split()
    if len(w) <= WINDOW_WORDS:
        return [text]
    return [" ".join(w[i : i + WINDOW_WORDS]) for i in range(0, len(w) - WINDOW_WORDS + WINDOW_STEP, WINDOW_STEP)]


def rerank(query: str, texts: list[str], model: str | None = None, labels: list[str] | None = None) -> dict[str, Any]:
    """A score per text (higher answers the query better), in the order given: its best window's."""
    name = model or DEFAULT
    started = time.time()
    m = _load(name)
    pairs: list[tuple[str, str]] = []
    owner: list[int] = []
    for i, t in enumerate(texts):
        head = f"{labels[i]}\n\n" if labels and i < len(labels) and labels[i] else ""
        for w in windows(t):
            pairs.append((query, head + w))
            owner.append(i)
    best = [float("-inf")] * len(texts)
    for i, s in zip(owner, m.predict(pairs, batch_size=16) if pairs else []):
        best[i] = max(best[i], float(s))
    return {"scores": best, "model": name, "windows": len(pairs), "ms": round((time.time() - started) * 1000)}
