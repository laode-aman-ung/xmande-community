"""REST endpoints for the "This PC" actuator in the Actuators popup (the user's own clicks)."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import actuator_log, pc_control
from .identity import CurrentUser

router = APIRouter(prefix="/actuators")


@router.get("/pc")
async def pc_status(user_id: CurrentUser) -> dict[str, Any]:
    try:
        status = await asyncio.to_thread(pc_control.status)
    except pc_control.PcControlError as exc:
        return {"available": False, "error": str(exc)}
    actions = [{"name": n, "risk": r, "description": d} for n, (r, d) in pc_control.ACTIONS.items()]
    return {"available": True, "status": status, "actions": actions}


class PcActionRequest(BaseModel):
    action: str
    value: float | None = None


@router.post("/pc")
async def pc_action(req: PcActionRequest, user_id: CurrentUser) -> dict[str, str]:
    # The popup confirms power actions itself before calling this.
    try:
        result = await asyncio.to_thread(pc_control.perform_logged, user_id, req.action, req.value, "user")
    except pc_control.PcControlError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"result": result}


@router.get("/log")
async def read_actuator_log(user_id: CurrentUser, limit: int = 20) -> list[dict[str, Any]]:
    return actuator_log.read_log(user_id, max(1, min(limit, actuator_log.LOG_LIMIT)))
