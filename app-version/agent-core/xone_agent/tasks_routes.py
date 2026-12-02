"""REST endpoints backing the Tasks app (the Assistant uses tasks_store directly)."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import tasks_store
from .identity import CurrentUser

router = APIRouter(prefix="/tasks")


@router.get("")
async def list_tasks(user_id: CurrentUser) -> list[dict[str, Any]]:
    return [asdict(t) for t in tasks_store.list_tasks(user_id)]


class TaskCreate(BaseModel):
    title: str
    notes: str = ""
    due: str | None = None


@router.post("")
async def create_task(req: TaskCreate, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return asdict(tasks_store.add_task(user_id, req.title, req.notes, req.due))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


class TaskUpdate(BaseModel):
    title: str | None = None
    notes: str | None = None
    due: str | None = None
    clear_due: bool = False
    done: bool | None = None
    reminded: bool | None = None


@router.patch("/{task_id}")
async def update_task(task_id: str, req: TaskUpdate, user_id: CurrentUser) -> dict[str, Any]:
    changes = {k: v for k, v in req.model_dump(exclude={"clear_due"}).items() if v is not None}
    if req.clear_due:
        changes["due"] = None
    try:
        task = tasks_store.update_task(user_id, task_id, changes)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if task is None:
        raise HTTPException(status_code=404, detail="Task not found")
    return asdict(task)


@router.delete("/{task_id}")
async def delete_task(task_id: str, user_id: CurrentUser) -> dict[str, str]:
    if not tasks_store.delete_task(user_id, task_id):
        raise HTTPException(status_code=404, detail="Task not found")
    return {"status": "deleted"}
