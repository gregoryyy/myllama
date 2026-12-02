"""HTTP service over a Unix socket: GET /health, POST /extract {path}, POST /page {html, url},
POST /ner {text, labels}, POST /ocr-words {data} and POST /redact {data, boxes} (images, M30),
POST /rerank {query, texts, model} (library hits, M31),
GET /voices and POST /speak {text, voice, speed} (Kokoro).

Started and stopped by the myllama server (uv run python -m myllama_worker --socket PATH).
Files are read from paths under the myllama data folder; nothing is fetched from the network.
"""
from __future__ import annotations

import argparse
import asyncio
import os

import uvicorn
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from . import extract as ex
from . import ner
from . import page as pg
from . import redact
from . import rerank as rr
from . import tts

app = FastAPI(title="myllama-worker")
# extraction is CPU-bound and libraries aren't all thread-safe: one at a time
_lock = asyncio.Lock()


class ExtractBody(BaseModel):
    path: str


class PageBody(BaseModel):
    html: str
    url: str | None = None


class SpeakBody(BaseModel):
    text: str
    voice: str = "af_heart"
    speed: float = 1.0


class ImageBody(BaseModel):
    data: str


class RedactBody(BaseModel):
    data: str
    boxes: list[list[float]]


class RerankBody(BaseModel):
    query: str
    texts: list[str]
    model: str | None = None
    # a passage's title and heading, put before each of its windows
    labels: list[str] | None = None


class NerBody(BaseModel):
    text: str
    labels: list[str] = ["person", "organization"]
    threshold: float = 0.5


@app.get("/health")
def health() -> dict:
    return {"ok": True, "pid": os.getpid(), **ex.capabilities(), "page": pg.available(), "ner": ner.available(), "tts": tts.available(), "redact": redact.available(), "rerank": rr.available()}


@app.post("/extract")
async def extract(body: ExtractBody) -> dict:
    async with _lock:
        try:
            return await asyncio.to_thread(ex.extract, body.path)
        except (FileNotFoundError, ValueError) as err:
            raise HTTPException(status_code=400, detail=str(err)) from err
        except Exception as err:  # extraction libraries raise all sorts of things
            raise HTTPException(status_code=500, detail=f"{type(err).__name__}: {err}") from err


@app.post("/page")
async def page(body: PageBody) -> dict:
    """A fetched web page's HTML to Markdown (the main text only)."""
    async with _lock:
        try:
            return await asyncio.to_thread(pg.extract, body.html, body.url)
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err
        except Exception as err:
            raise HTTPException(status_code=500, detail=f"{type(err).__name__}: {err}") from err


@app.post("/ner")
async def find_names(body: NerBody) -> dict:
    async with _lock:
        try:
            return {"entities": await asyncio.to_thread(ner.find, body.text, body.labels, body.threshold)}
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err
        except Exception as err:
            raise HTTPException(status_code=500, detail=f"{type(err).__name__}: {err}") from err


# speech has its own lock: a sentence shouldn't wait for a long extraction
_speak_lock = asyncio.Lock()


@app.post("/ocr-words")
async def ocr_words(body: ImageBody) -> dict:
    """The words in an image (base64) with their boxes in pixels, for blacking out names (M30)."""
    async with _lock:
        try:
            # on the event loop's thread: Live Text returns nothing from a worker thread
            return redact.words(body.data)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(422, str(e)) from e


@app.post("/redact")
async def redact_image(body: RedactBody) -> dict:
    """The image with the boxes painted black, as base64 PNG."""
    try:
        return {"mime": "image/png", "data": await asyncio.to_thread(redact.black_out, body.data, body.boxes)}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, str(e)) from e


# reranking runs apart from extraction: a search shouldn't wait for a long PDF
_rerank_lock = asyncio.Lock()


@app.post("/rerank")
async def rerank(body: RerankBody) -> dict:
    """Scores for library passages against a question (a cross-encoder, M31)."""
    if not rr.HAVE_RERANK:
        raise HTTPException(501, "the rerank extra isn't installed")
    async with _rerank_lock:
        try:
            return await asyncio.to_thread(rr.rerank, body.query, body.texts, body.model, body.labels)
        except Exception as e:  # noqa: BLE001
            raise HTTPException(422, str(e)) from e


@app.get("/voices")
async def list_voices() -> dict:
    return {"voices": await asyncio.to_thread(tts.voices)}


@app.post("/speak")
async def speak(body: SpeakBody) -> dict:
    async with _speak_lock:
        try:
            return await asyncio.to_thread(tts.speak, body.text, body.voice, body.speed)
        except ValueError as err:
            raise HTTPException(status_code=400, detail=str(err)) from err
        except Exception as err:
            raise HTTPException(status_code=500, detail=f"{type(err).__name__}: {err}") from err


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--socket", required=True)
    args = parser.parse_args()
    if os.path.exists(args.socket):
        os.unlink(args.socket)
    uvicorn.run(app, uds=args.socket, log_level="warning")


if __name__ == "__main__":
    main()
