"""FastAPI routes for Claude-style Memory (XMANDE.md, topic memories, thread search index)."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, Query
from pydantic import BaseModel

from . import memory
from .identity import CurrentUser

router = APIRouter(prefix="/memory", tags=["memory"])


class SaveMemoryRequest(BaseModel):
    topic: str
    content: str
    scope: str = "auto"
    cwd: str | None = None


class InstructionsUpdateRequest(BaseModel):
    content: str


class ThreadSyncRequest(BaseModel):
    id: str
    title: str = "Untitled"
    workspace_path: str = ""
    updated_at: float = 0.0
    history: list[dict[str, Any]] = []


@router.get("/entries")
async def get_memories(
    scope: str | None = Query(default=None),
    cwd: str | None = Query(default=None),
    q: str | None = Query(default=None),
) -> dict:
    items = memory.list_memories(scope=scope, cwd=cwd, query=q)
    return {"entries": [asdict(e) for e in items]}


@router.post("/entries")
async def post_memory(req: SaveMemoryRequest) -> dict:
    entry = memory.save_memory(req.topic, req.content, scope=req.scope, cwd=req.cwd)
    return asdict(entry)


@router.delete("/entries/{target}")
async def remove_memory(
    target: str,
    scope: str | None = Query(default=None),
    cwd: str | None = Query(default=None),
) -> dict[str, int]:
    return {"removed": memory.delete_memory(target, scope=scope, cwd=cwd)}


@router.get("/instructions")
async def get_instructions() -> dict[str, str]:
    return {
        "path": str(memory.global_instructions_path()),
        "content": memory.read_global_instructions(),
    }


@router.post("/instructions")
async def save_instructions(req: InstructionsUpdateRequest) -> dict[str, str]:
    path = memory.write_global_instructions(req.content)
    return {"status": "saved", "path": path}


@router.post("/threads/sync")
async def sync_thread(req: ThreadSyncRequest, user_id: CurrentUser) -> dict[str, bool]:
    memory.sync_thread_snapshot(user_id, req.model_dump())
    return {"ok": True}
