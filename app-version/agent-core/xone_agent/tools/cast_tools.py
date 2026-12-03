"""Assistant tools for Cast to TV (cast.py): Chromecast, Google TV and TVs with Chromecast built-in.

- ``cast_devices``: the TVs on the network (read only);
- ``cast_to_tv`` (requires_approval): show a presentation or play a video on a TV — the
  user's Allow click, since it puts a file on a screen other people can see;
- ``cast_control``: next/previous slide, go to slide, auto-advance, pause/play/seek, volume,
  stop — direct, once something is on the TV;
- ``cast_status``: what's on, which slide, and that slide's speaker notes.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .. import cast, cast_slides
from ..paths import data_dir, user_scope
from .base import Tool

# Documents go to the TV as the Out-View of XMANDE's own viewer — the only thing external screens
# show — so the desktop opens them there and casts that. Videos are played by the TV itself.
VIEWER_FOR = {".md": "markdown", ".markdown": "markdown", ".pdf": "pdf", ".html": "slides", ".htm": "slides", ".json": "slides"}


class _UserTool(Tool):
    def __init__(self, user_id: int | None = None, cwd: str | None = None) -> None:
        self._user_id = user_id
        self._cwd = cwd


class CastDevicesTool(_UserTool):
    name = "cast_devices"
    description = "List the TVs XMANDE can cast to (Chromecast, Google TV / Android TV, TVs with Chromecast built-in) on this network."
    parameters: dict[str, Any] = {"type": "object", "properties": {"refresh": {"type": "boolean", "description": "Search the network again."}}}

    async def run(self, arguments: dict[str, Any]) -> str:
        try:
            found = await cast.devices(bool(arguments.get("refresh")))
        except Exception as exc:  # noqa: BLE001
            return f"Error: couldn't look for TVs: {exc}"
        if not found:
            return "No Chromecast or Chromecast-enabled TV found on this network. It must be on, and on the same Wi-Fi as this PC."
        return json.dumps({"tvs": [{"name": d.name, "model": d.model} for d in found]})


class CastToTvTool(_UserTool):
    name = "cast_to_tv"
    description = (
        "Show a document on a TV (Chromecast / Google TV), or play a video there. The user must click Allow. "
        "'path': a slide deck (.html for XMANDE Slides), a Markdown file (.md), a PDF or a PowerPoint (.pptx) — it opens "
        "in XMANDE's viewer and that viewer's Out-View goes to the TV, following the pages the user turns in XMANDE; or a "
        "video file (.mp4, .webm, .mkv, .mov), played by the TV. 'url': a video or YouTube link instead. To make a new "
        "presentation first, write an .html slide deck for XMANDE Slides (about one slide per minute of the talk) and "
        "pass its path here. Only when the user asks in their own message."
    )
    requires_approval = True
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File to show (relative to the workspace, or absolute)."},
            "url": {"type": "string", "description": "A video or YouTube link, instead of a file."},
            "tv": {"type": "string", "description": "TV name from cast_devices; may be omitted when there is only one."},
            "target_minutes": {"type": "number", "description": "Planned length of the talk, for the presenter's timer."},
            "auto_seconds": {"type": "number", "description": "Turn slides automatically every N seconds (5-600)."},
        },
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        path = str(arguments.get("path") or "").strip().strip('"')
        if path and not Path(path).is_absolute():
            path = str(Path(self._cwd or Path.home() / "XMANDE") / path)
        suffix = Path(path).suffix.lower() if path else ""
        if suffix == ".pptx" or suffix in VIEWER_FOR:
            return await self._out_view(Path(path), arguments.get("tv"))
        try:
            st = await cast.start(
                self._user_id,  # type: ignore[arg-type]
                "assistant",
                device_ref=arguments.get("tv"),
                path=path or None,
                url=arguments.get("url") or None,
                auto_seconds=arguments.get("auto_seconds"),
                target_minutes=arguments.get("target_minutes"),
            )
        except (ValueError, cast.CastError) as exc:
            return f"Error: {exc}"
        if st["kind"] == "slides":
            return f"Presenting '{st['title']}' on {st['device']['name']}: slide 1 of {st['slides']}. The user can turn slides in XMANDE (Actuators → TV & Cast) or ask you."
        return f"Playing '{st['title']}' on {st['device']['name']}."

    async def _out_view(self, file: Path, tv: Any) -> str:
        if not file.is_file():
            return f"Error: {file} doesn't exist."
        if file.suffix.lower() == ".pptx":
            import asyncio

            pdf = await asyncio.to_thread(cast_slides.pptx_to_pdf, file, data_dir() / "cast" / user_scope(self._user_id))
            if pdf is None:
                return "Error: XMANDE needs PowerPoint or LibreOffice to show a .pptx; or save it as PDF first."
            file = pdf
        app = VIEWER_FOR[file.suffix.lower()]
        return json.dumps(
            {
                "ui_action": "cast_outview",
                "app": app,
                "path": str(file),
                "tv": str(tv) if tv else None,
                "message": f"Opening {file.name} in XMANDE's {app} viewer and casting its Out-View to the TV. Pages turned in XMANDE follow on the TV.",
            }
        )


class CastControlTool(_UserTool):
    name = "cast_control"
    description = (
        "Control what's on the TV: for slides next, previous, goto (value = slide number), auto (value = seconds, 0 = off); "
        "for videos pause, play, seek (value = seconds); volume (value 0-1); stop. Direct, no confirmation."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["next", "previous", "goto", "auto", "pause", "play", "seek", "volume", "stop"]},
            "value": {"type": "number"},
        },
        "required": ["action"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        try:
            st = await cast.control(self._user_id, str(arguments.get("action", "")), "assistant", arguments.get("value"))  # type: ignore[arg-type]
        except Exception as exc:  # noqa: BLE001
            return f"Error: {exc}"
        if st.get("stopped"):
            return "Stopped casting."
        if st["kind"] == "slides":
            return f"Slide {st['slide']} of {st['slides']}." + (f" Notes: {st['notes']}" if st.get("notes") else "")
        return "Paused." if st.get("paused") else "Playing."


class CastStatusTool(_UserTool):
    name = "cast_status"
    description = "What's on the TV now: the presentation and slide (with that slide's speaker notes and the elapsed time), or the video."
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, arguments: dict[str, Any]) -> str:
        session = cast.current(self._user_id)
        if session is None:
            return "Nothing is being cast."
        return json.dumps(session.public(), ensure_ascii=False)
