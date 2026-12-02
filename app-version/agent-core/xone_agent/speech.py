"""Local speech-to-text with faster-whisper (no audio leaves the machine).

The model (default "small", ~460 MB, good enough for Indonesian) is downloaded
from Hugging Face on first use into agent-core's data dir, then reused offline.
XONE_WHISPER_MODEL overrides it (e.g. "base" for speed, "medium" for accuracy).
"""

from __future__ import annotations

import os
import threading
from pathlib import Path
from typing import Any

from .paths import data_dir

MODEL_NAME = os.environ.get("XONE_WHISPER_MODEL", "small")
_model: Any = None
_lock = threading.Lock()


def _model_dir() -> Path:
    path = data_dir() / "whisper"
    path.mkdir(parents=True, exist_ok=True)
    return path


def is_model_downloaded() -> bool:
    return any(_model_dir().glob(f"models--Systran--faster-whisper-{MODEL_NAME}/snapshots/*/model.bin"))


def _get_model() -> Any:
    global _model
    with _lock:
        if _model is None:
            from faster_whisper import WhisperModel

            _model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", download_root=str(_model_dir()))
        return _model


def warm_up() -> None:
    """Load the model ahead of time (when it's already downloaded) so the first voice input
    doesn't wait for it. Never downloads: that stays a first-use action."""
    if is_model_downloaded():
        _get_model()


def transcribe_file(path: Path, language: str | None = None, fast: bool = False) -> dict[str, Any]:
    segments, info = _get_model().transcribe(
        str(path), language=language or None, vad_filter=True, beam_size=1 if fast else 5
    )
    text = " ".join(segment.text.strip() for segment in segments).strip()
    return {"text": text, "language": info.language, "duration": round(info.duration, 1)}
