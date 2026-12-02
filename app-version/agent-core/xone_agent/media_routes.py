"""REST endpoints for speech-to-text, OCR, and spreadsheet open/save."""

from __future__ import annotations

import asyncio
import subprocess
import sys
import tempfile
from pathlib import Path
import tempfile
from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel

from . import documents, ocr, speech, tts

router = APIRouter()

_AUDIO_SUFFIX = {"audio/webm": ".webm", "audio/ogg": ".ogg", "audio/wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a"}
_MAX_UPLOAD_BYTES = 50_000_000


@router.get("/weather")
async def weather(location: str) -> dict[str, str]:
    """Plain-text weather summary (the same one the Assistant's get_weather returns)."""
    from .tools.web_tools import WeatherTool

    return {"text": await WeatherTool().run({"location": location})}


@router.get("/transcribe/status")
async def transcribe_status() -> dict[str, Any]:
    return {"model": speech.MODEL_NAME, "downloaded": speech.is_model_downloaded()}


@router.post("/transcribe")
async def transcribe(request: Request, language: str | None = None, fast: bool = False) -> dict[str, Any]:
    """Body: the raw audio bytes (e.g. a MediaRecorder webm blob). `fast` trades a little
    accuracy for speed (greedy decoding), for voice conversations."""
    audio = await request.body()
    if not audio:
        raise HTTPException(status_code=400, detail="No audio received.")
    if len(audio) > _MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Recording too large to transcribe here.")
    suffix = _AUDIO_SUFFIX.get(request.headers.get("content-type", "").split(";")[0], ".webm")
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / f"audio{suffix}"
        path.write_bytes(audio)
        try:
            return await asyncio.to_thread(speech.transcribe_file, path, language, fast)
        except Exception as exc:  # noqa: BLE001 - decode/model errors go back to the UI
            raise HTTPException(status_code=500, detail=f"Transcription failed: {exc}") from exc


@router.get("/tts/status")
async def tts_status(language: str | None = None) -> dict[str, Any]:
    lang = tts.voice_language(language)
    return {"language": lang, "voice": tts.VOICES[lang][0], "downloaded": tts.is_voice_downloaded(lang)}


class SpeakRequest(BaseModel):
    text: str
    language: str | None = None


def _synthesize_isolated(text: str, language: str | None) -> bytes:
    """Run Piper TTS in a child process in frozen builds so native ORT crashes cannot kill the server."""
    if not getattr(sys, "frozen", False):
        return tts.synthesize(text, language)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        out_path = Path(tmp.name)
    try:
        res = subprocess.run(
            [sys.executable, "--tts-worker", text, language or "", str(out_path)],
            capture_output=True,
            text=True,
            timeout=60,
        )
        if res.returncode != 0:
            raise RuntimeError(res.stderr.strip() or f"tts worker exited {res.returncode}")
        return out_path.read_bytes()
    finally:
        out_path.unlink(missing_ok=True)


@router.post("/tts")
async def speak(req: SpeakRequest) -> Response:
    """The Assistant's reply as speech (WAV), synthesized locally with Piper."""
    try:
        wav = await asyncio.to_thread(_synthesize_isolated, req.text, req.language)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - download/model errors go back to the UI
        raise HTTPException(status_code=500, detail=f"Speech failed: {exc}") from exc
    return Response(content=wav, media_type="audio/wav")


@router.post("/ocr")
async def ocr_image(request: Request) -> dict[str, str]:
    """Body: the raw image bytes (PNG/JPEG)."""
    image = await request.body()
    if not image:
        raise HTTPException(status_code=400, detail="No image received.")
    try:
        return {"text": await asyncio.to_thread(ocr.image_to_text, image)}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=f"OCR failed: {exc}") from exc


@router.get("/sheet/read")
async def sheet_read(path: str) -> dict[str, Any]:
    target = Path(path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    try:
        return {"path": str(target), "sheets": await asyncio.to_thread(documents.read_sheets, target)}
    except documents.UnsupportedDocument as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class SheetWriteRequest(BaseModel):
    path: str
    rows: list[list[Any]]
    sheet_name: str = "Sheet1"


@router.post("/sheet/write")
async def sheet_write(req: SheetWriteRequest) -> dict[str, str]:
    try:
        await asyncio.to_thread(documents.write_sheet, Path(req.path), req.rows, req.sheet_name)
    except documents.UnsupportedDocument as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"status": "saved"}
