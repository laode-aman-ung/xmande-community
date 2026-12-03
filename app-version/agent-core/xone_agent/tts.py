"""Local text-to-speech with Piper (no text leaves the machine), for the Assistant's voice mode.

Windows' built-in voices are often English-only and Electron can't reach them, so XMANDE
speaks with Piper's neural voices instead. Each voice (~60 MB) is downloaded from the
official rhasspy/piper-voices repository on first use into agent-core's data dir, then
reused offline.
"""

from __future__ import annotations

import io
import threading
import wave
from pathlib import Path
from typing import Any

import httpx

from .paths import data_dir

_VOICE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main"

# Spoken language (as Whisper reports it) -> Piper voice.
VOICES: dict[str, tuple[str, str]] = {
    "id": ("id_ID-news_tts-medium", "id/id_ID/news_tts/medium"),
    "en": ("en_US-lessac-medium", "en/en_US/lessac/medium"),
}
DEFAULT_LANGUAGE = "id"
MAX_TEXT_CHARS = 2000

_loaded: dict[str, Any] = {}
_lock = threading.Lock()


def voice_language(language: str | None) -> str:
    lang = (language or "").lower().split("-")[0]
    return lang if lang in VOICES else DEFAULT_LANGUAGE


def _voice_dir() -> Path:
    path = data_dir() / "piper"
    path.mkdir(parents=True, exist_ok=True)
    return path


def _files(language: str) -> tuple[Path, Path]:
    name, _ = VOICES[language]
    return _voice_dir() / f"{name}.onnx", _voice_dir() / f"{name}.onnx.json"


def is_voice_downloaded(language: str | None) -> bool:
    model, config = _files(voice_language(language))
    return model.is_file() and config.is_file()


def _download(language: str) -> None:
    name, folder = VOICES[language]
    for suffix in (".onnx.json", ".onnx"):  # the small config first: fails fast if offline
        target = _voice_dir() / f"{name}{suffix}"
        if target.is_file():
            continue
        partial = target.with_suffix(target.suffix + ".part")
        with httpx.stream("GET", f"{_VOICE_BASE_URL}/{folder}/{name}{suffix}", follow_redirects=True, timeout=60) as resp:
            resp.raise_for_status()
            with partial.open("wb") as fh:
                for chunk in resp.iter_bytes():
                    fh.write(chunk)
        partial.replace(target)  # only complete files ever get the final name


def _voice(language: str) -> Any:
    with _lock:
        if language not in _loaded:
            if not is_voice_downloaded(language):
                _download(language)
            from piper import PiperVoice

            model, config = _files(language)
            _loaded[language] = PiperVoice.load(model, config_path=config)
        return _loaded[language]


def synthesize(text: str, language: str | None = None) -> bytes:
    """WAV bytes of `text` spoken in `language` (falls back to Indonesian)."""
    text = text.strip()[:MAX_TEXT_CHARS]
    if not text:
        raise ValueError("Nothing to say.")
    voice = _voice(voice_language(language))
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        voice.synthesize_wav(text, wav_file)
    return buffer.getvalue()
