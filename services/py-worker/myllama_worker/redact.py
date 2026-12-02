"""Images in chats that mask (ROAD.md M30): the words in an image, with their boxes, and a copy with
boxes blacked out. The server decides what to black out (names and identifiers, the same masking as
text); this module only reads and paints.

Words come from macOS Live Text (ocrmac, framework "livetext"), one box per word. Where Live Text
isn't available, Vision's line boxes are used instead, so a match blacks out its whole line.
Images arrive as base64 and leave as base64 PNG: nothing is written to disk.
"""
from __future__ import annotations

import base64
import io
from typing import Any

from PIL import Image, ImageDraw

try:
    from ocrmac import ocrmac  # type: ignore

    HAVE_OCR = True
except ImportError:  # not macOS, or the "ocr" extra isn't installed
    HAVE_OCR = False


def available() -> str | None:
    return "ocrmac (Live Text words, Vision lines)" if HAVE_OCR else None


def _image(data: str) -> Image.Image:
    im = Image.open(io.BytesIO(base64.b64decode(data)))
    im.load()
    return im.convert("RGB")


def _lines(found: list) -> list[dict[str, Any]]:
    """(text, conf, (x1, y1, x2, y2)) in reading order → words with a line number: a word joins the
    line before when their vertical centres are within 60% of a word's height."""
    words: list[dict[str, Any]] = []
    line = -1
    prev: tuple[float, float] | None = None
    for text, _conf, (x1, y1, x2, y2) in found:
        cy, h = (y1 + y2) / 2, max(1.0, y2 - y1)
        if prev is None or abs(cy - prev[0]) > max(h, prev[1]) * 0.6:
            line += 1
        prev = (cy, h)
        words.append({"text": text, "box": [round(x1), round(y1), round(x2), round(y2)], "line": line})
    return words


def _vision_lines(im: Image.Image) -> list[dict[str, Any]]:
    """Vision's observations (lines) as words, boxes turned into pixels from the top."""
    w, h = im.size
    out = []
    for i, (text, _conf, (x, y, bw, bh)) in enumerate(ocrmac.OCR(im, recognition_level="accurate").recognize()):
        out.append({"text": text, "box": [round(x * w), round((1 - y - bh) * h), round((x + bw) * w), round((1 - y) * h)], "line": i})
    out.sort(key=lambda r: (r["box"][1], r["box"][0]))
    for i, r in enumerate(out):
        r["line"] = i
    return out


def words(data: str) -> dict[str, Any]:
    """The words in an image: {width, height, unit: "word" | "line", words: [{text, box, line}]}."""
    if not HAVE_OCR:
        raise RuntimeError("no text recognition on this machine (macOS with the ocr extra)")
    im = _image(data)
    try:
        found = ocrmac.OCR(im, framework="livetext", unit="token").recognize(px=True)
    except Exception:  # Live Text needs macOS 13
        found = []
    if found:
        return {"width": im.width, "height": im.height, "unit": "word", "words": _lines(found)}
    # Live Text found nothing (or isn't there, or ran off the main thread): Vision's lines are coarser but safe
    return {"width": im.width, "height": im.height, "unit": "line", "words": _vision_lines(im)}


def black_out(data: str, boxes: list[list[float]], pad: int = 3) -> str:
    """The image with each box (x1, y1, x2, y2 in pixels) painted black, as base64 PNG."""
    im = _image(data)
    d = ImageDraw.Draw(im)
    for x1, y1, x2, y2 in boxes:
        d.rectangle([max(0, x1 - pad), max(0, y1 - pad), min(im.width, x2 + pad), min(im.height, y2 + pad)], fill="black")
    buf = io.BytesIO()
    im.save(buf, format="PNG", optimize=True)
    return base64.b64encode(buf.getvalue()).decode()
