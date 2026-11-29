"""Neural voices with Kokoro (optional: `uv run --extra tts`), for reading answers aloud.

The model files (kokoro-v1.0.onnx, ~310 MB, and voices-v1.0.bin, ~27 MB, from the kokoro-onnx
releases on GitHub) are looked for in $MYLLAMA_KOKORO_DIR, else ~/.cache/kokoro. Nothing is
downloaded here. Speech is made on this computer and returned as 16-bit WAV.
"""
from __future__ import annotations

import base64
import io
import os
import threading
import wave
from typing import Any

DIR = os.path.expanduser(os.environ.get("MYLLAMA_KOKORO_DIR", "~/.cache/kokoro"))
MODEL = os.path.join(DIR, "kokoro-v1.0.onnx")
VOICES = os.path.join(DIR, "voices-v1.0.bin")

try:
    import kokoro_onnx  # noqa: F401

    HAVE_TTS = os.path.exists(MODEL) and os.path.exists(VOICES)
except ImportError:  # the "tts" extra isn't installed
    HAVE_TTS = False

# the first letter of a voice is its language
LANGS = {"a": "en-us", "b": "en-gb", "e": "es", "f": "fr-fr", "h": "hi", "i": "it", "j": "ja", "p": "pt-br", "z": "cmn"}

_model: Any = None
_lock = threading.Lock()


def available() -> str | None:
    return "Kokoro v1.0" if HAVE_TTS else None


def _load() -> Any:
    global _model
    with _lock:
        if _model is None:
            from kokoro_onnx import Kokoro

            _model = Kokoro(MODEL, VOICES)
    return _model


def voices() -> list[dict[str, str]]:
    if not HAVE_TTS:
        return []
    return [{"id": v, "lang": LANGS.get(v[0], "en-us"), "gender": "female" if v[1:2] == "f" else "male"} for v in _load().get_voices()]


def speak(text: str, voice: str = "af_heart", speed: float = 1.0) -> dict[str, Any]:
    if not HAVE_TTS:
        raise ValueError("Kokoro isn't set up (the tts extra or its model files are missing)")
    model = _load()
    if voice not in model.get_voices():
        raise ValueError(f"no Kokoro voice {voice}")
    samples, rate = model.create(text, voice=voice, speed=max(0.5, min(2.0, speed)), lang=LANGS.get(voice[0], "en-us"))
    pcm = (samples.clip(-1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return {"wav": base64.b64encode(buf.getvalue()).decode("ascii"), "seconds": len(samples) / rate}
