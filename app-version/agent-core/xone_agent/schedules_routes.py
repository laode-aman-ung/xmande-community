"""FastAPI routes for scheduled tasks (schedules.py) and the Welcome briefing (daily_briefing.py),
per signed-in XMANDE user."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import daily_briefing, schedules
from .identity import CurrentUser

router = APIRouter(tags=["schedules"])


def _view(s: schedules.Schedule) -> dict[str, Any]:
    return {**asdict(s), "when": schedules.describe(s)}


@router.get("/schedules")
async def list_schedules(user_id: CurrentUser) -> list[dict[str, Any]]:
    return [_view(s) for s in schedules.list_schedules(user_id)]


@router.post("/schedules")
async def save_schedule(body: dict[str, Any], user_id: CurrentUser) -> dict[str, Any]:
    try:
        return _view(schedules.upsert(user_id, body))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/schedules/{schedule_id}")
async def delete_schedule(schedule_id: str, user_id: CurrentUser) -> dict:
    if not schedules.delete(user_id, schedule_id):
        raise HTTPException(status_code=404, detail="Scheduled task not found")
    return {"status": "deleted"}


class EnabledRequest(BaseModel):
    enabled: bool


@router.post("/schedules/{schedule_id}/enabled")
async def set_enabled(schedule_id: str, req: EnabledRequest, user_id: CurrentUser) -> dict[str, Any]:
    s = schedules.set_enabled(user_id, schedule_id, req.enabled)
    if s is None:
        raise HTTPException(status_code=404, detail="Scheduled task not found")
    return _view(s)


@router.post("/schedules/{schedule_id}/run")
async def run_schedule(schedule_id: str, user_id: CurrentUser) -> dict[str, Any]:
    try:
        item = await schedules.run_now(user_id, schedule_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"posted": item}


@router.get("/schedules/inbox")
async def schedule_inbox(user_id: CurrentUser, since: float = 0) -> list[dict[str, Any]]:
    return schedules.inbox(user_id, since)


class BriefingRequest(BaseModel):
    provider: str | None = None
    model: str | None = None
    events: list[dict[str, Any]] = []
    language: str = "id"
    name: str = ""


@router.post("/briefing/today")
async def briefing_today(req: BriefingRequest, user_id: CurrentUser) -> dict[str, Any]:
    """The Welcome window's first-of-the-day briefing: spoken text and highlights."""
    return await daily_briefing.compose(user_id, req.provider, req.model, req.events, req.language, req.name)
