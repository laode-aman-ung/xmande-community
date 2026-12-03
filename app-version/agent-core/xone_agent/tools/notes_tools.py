"""Assistant tools for Keep notes. Local and easy to undo, so they apply directly."""

from __future__ import annotations

from typing import Any

from .. import notes_store
from .base import Tool

_MAX_LISTED = 30
_PREVIEW_CHARS = 300


def _describe(note: notes_store.Note) -> str:
    pin = "📌 " if note.pinned else ""
    title = note.title or "(untitled)"
    text = note.text.strip().replace("\n", " / ")
    if len(text) > _PREVIEW_CHARS:
        text = text[:_PREVIEW_CHARS] + "…"
    return f"{pin}{title}" + (f": {text}" if text else "")


class AddNoteTool(Tool):
    name = "add_note"
    description = (
        "Save a quick note to the user's Keep notes (the Keep icon in XMANDE's title bar). Use for "
        "'catat...', 'simpan catatan...', 'note this', 'take a note'. For something with a due time, "
        "use add_task instead. Applied immediately — it's local and easy to undo."
    )
    parameters = {
        "type": "object",
        "properties": {
            "title": {"type": "string", "description": "Short title (optional)."},
            "text": {"type": "string", "description": "The note itself."},
            "pinned": {"type": "boolean", "description": "Pin it to the top (only if the user asks)."},
        },
        "required": ["text"],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        try:
            note = notes_store.add_note(
                self._user_id,
                str(arguments.get("title") or ""),
                str(arguments.get("text") or ""),
                pinned=bool(arguments.get("pinned")),
            )
        except ValueError as exc:
            return f"Error: {exc}"
        return f"Saved to Keep: {_describe(note)}"


class SearchNotesTool(Tool):
    name = "search_notes"
    description = (
        "Search or list the user's Keep notes. Pass 'query' to find notes containing words (in the "
        "title or text); leave it out to list the latest notes."
    )
    parameters = {
        "type": "object",
        "properties": {"query": {"type": "string"}},
        "required": [],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        query = str(arguments.get("query") or "").strip()
        notes = notes_store.list_notes(self._user_id, query or None)
        if not notes:
            return f"No Keep notes match '{query}'." if query else "The user has no Keep notes yet."
        lines = [f"{len(notes)} note(s){' matching ' + repr(query) if query else ''}:"]
        lines += [f"- {_describe(n)}" for n in notes[:_MAX_LISTED]]
        if len(notes) > _MAX_LISTED:
            lines.append(f"(and {len(notes) - _MAX_LISTED} more)")
        return "\n".join(lines)
