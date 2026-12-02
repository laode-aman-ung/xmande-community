"""REST endpoints backing the Keep popup (the Assistant uses notes_store directly)."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import notes_store
from .identity import CurrentUser

router = APIRouter(prefix="/notes")


@router.get("")
async def list_notes(user_id: CurrentUser, q: str | None = None) -> list[dict[str, Any]]:
    return [asdict(n) for n in notes_store.list_notes(user_id, q)]


class NoteCreate(BaseModel):
    title: str = ""
    text: str = ""
    color: str = "default"
    pinned: bool = False


@router.post("")
async def create_note(req: NoteCreate, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return asdict(notes_store.add_note(user_id, req.title, req.text, req.color, req.pinned))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class NoteUpdate(BaseModel):
    title: str | None = None
    text: str | None = None
    color: str | None = None
    pinned: bool | None = None


@router.patch("/{note_id}")
async def update_note(note_id: str, req: NoteUpdate, user_id: CurrentUser) -> dict[str, Any]:
    changes = {k: v for k, v in req.model_dump().items() if v is not None}
    try:
        note = notes_store.update_note(user_id, note_id, changes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if note is None:
        raise HTTPException(status_code=404, detail="Note not found")
    return asdict(note)


@router.delete("/{note_id}")
async def delete_note(note_id: str, user_id: CurrentUser) -> dict[str, str]:
    if not notes_store.delete_note(user_id, note_id):
        raise HTTPException(status_code=404, detail="Note not found")
    return {"status": "deleted"}
