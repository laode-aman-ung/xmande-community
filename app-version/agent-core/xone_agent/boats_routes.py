"""FastAPI routes for robot boats (boats.py), per signed-in XMANDE user: the user's own clicks."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import boats
from .boats import BoatError
from .identity import CurrentUser

router = APIRouter(prefix="/boats", tags=["boats"])


class CommandRequest(BaseModel):
    action: str
    amount: float | None = None
    lat: float | None = None
    lon: float | None = None


def _boat(user_id: int, boat_id: str) -> boats.Boat:
    boat = boats.find(user_id, boat_id)
    if boat is None:
        raise HTTPException(status_code=404, detail="Boat not found")
    return boat


@router.get("")
async def list_boats(user_id: CurrentUser) -> list[dict[str, Any]]:
    return [asdict(b) for b in boats.list_boats(user_id)]


@router.post("")
async def save_boat(body: dict[str, Any], user_id: CurrentUser) -> dict[str, Any]:
    try:
        return asdict(boats.upsert(user_id, body, body.get("id")))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{boat_id}")
async def delete_boat(boat_id: str, user_id: CurrentUser) -> dict:
    boats.delete(user_id, _boat(user_id, boat_id).id)
    return {"status": "deleted"}


@router.post("/stop-all")
async def stop_all(user_id: CurrentUser) -> dict:
    return {"results": await boats.stop_all(user_id, "user")}


@router.get("/{boat_id}/status")
async def boat_status(boat_id: str, user_id: CurrentUser) -> dict:
    try:
        return await boats.status(user_id, _boat(user_id, boat_id))
    except BoatError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{boat_id}/command")
async def boat_command(boat_id: str, req: CommandRequest, user_id: CurrentUser) -> dict:
    boat = _boat(user_id, boat_id)
    try:
        return {"result": await boats.command(user_id, boat, req.action, "user", req.amount, req.lat, req.lon)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except BoatError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
