"""Keep notes (quick notes like Google Keep), one JSON file per XMANDE user.

Kept in agent-core (not the renderer's localStorage) so the Assistant's tools can add to
and search the same notes the Keep popup shows.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from .paths import data_dir, user_scope

COLORS = ("default", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray")
MAX_TITLE_CHARS = 200
MAX_TEXT_CHARS = 20000

_lock = threading.Lock()


@dataclass
class Note:
    id: str
    title: str = ""
    text: str = ""
    color: str = "default"
    pinned: bool = False
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)


def _file(user_id: int | None) -> Path:
    return data_dir() / f"notes_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Note]:
    path = _file(user_id)
    if not path.is_file():
        return []
    try:
        return [Note(**item) for item in json.loads(path.read_text(encoding="utf-8"))]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, notes: list[Note]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(n) for n in notes], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def _clean(title: Any, text: Any, color: Any = "default") -> tuple[str, str, str]:
    title = str(title or "").strip()[:MAX_TITLE_CHARS]
    text = str(text or "").rstrip()[:MAX_TEXT_CHARS]
    color = str(color or "default")
    if color not in COLORS:
        raise ValueError(f"Unknown color '{color}'. Use one of: {', '.join(COLORS)}.")
    return title, text, color


def list_notes(user_id: int | None, query: str | None = None) -> list[Note]:
    """Pinned first, then most recently edited. `query` matches title or text."""
    with _lock:
        notes = _load(user_id)
    q = (query or "").strip().lower()
    if q:
        notes = [n for n in notes if q in n.title.lower() or q in n.text.lower()]
    return sorted(notes, key=lambda n: (not n.pinned, -n.updated_at))


def add_note(user_id: int | None, title: str = "", text: str = "", color: str = "default", pinned: bool = False) -> Note:
    title, text, color = _clean(title, text, color)
    if not title and not text.strip():
        raise ValueError("A note needs a title or some text.")
    note = Note(id=uuid.uuid4().hex[:12], title=title, text=text, color=color, pinned=bool(pinned))
    with _lock:
        notes = _load(user_id)
        notes.append(note)
        _save(user_id, notes)
    return note


def update_note(user_id: int | None, note_id: str, changes: dict[str, Any]) -> Note | None:
    with _lock:
        notes = _load(user_id)
        for note in notes:
            if note.id != note_id:
                continue
            title, text, color = _clean(
                changes.get("title", note.title), changes.get("text", note.text), changes.get("color", note.color)
            )
            note.title, note.text, note.color = title, text, color
            if "pinned" in changes and changes["pinned"] is not None:
                note.pinned = bool(changes["pinned"])
            note.updated_at = time.time()
            _save(user_id, notes)
            return note
    return None


def delete_note(user_id: int | None, note_id: str) -> bool:
    with _lock:
        notes = _load(user_id)
        remaining = [n for n in notes if n.id != note_id]
        if len(remaining) == len(notes):
            return False
        _save(user_id, remaining)
        return True
