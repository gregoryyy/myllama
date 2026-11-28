"""HTTP service over a Unix socket: GET /health, POST /extract {path}.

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

app = FastAPI(title="myllama-worker")
# extraction is CPU-bound and libraries aren't all thread-safe: one at a time
_lock = asyncio.Lock()


class ExtractBody(BaseModel):
    path: str


@app.get("/health")
def health() -> dict:
    return {"ok": True, "pid": os.getpid(), **ex.capabilities()}


@app.post("/extract")
async def extract(body: ExtractBody) -> dict:
    async with _lock:
        try:
            return await asyncio.to_thread(ex.extract, body.path)
        except (FileNotFoundError, ValueError) as err:
            raise HTTPException(status_code=400, detail=str(err)) from err
        except Exception as err:  # extraction libraries raise all sorts of things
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
