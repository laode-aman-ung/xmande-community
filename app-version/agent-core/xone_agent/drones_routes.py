"""FastAPI routes for drones (drones.py), per signed-in XMANDE user: the user's own clicks.
The emergency motor stop lives only here, never as an Assistant tool."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import drones
from .drone_drivers import DroneError
from .identity import CurrentUser

router = APIRouter(prefix="/drones", tags=["drones"])


class FlyRequest(BaseModel):
    action: str
    amount: float | None = None


def _drone(user_id: int, drone_id: str) -> drones.Drone:
    drone = drones.find(user_id, drone_id)
    if drone is None:
        raise HTTPException(status_code=404, detail="Drone not found")
    return drone


@router.get("")
async def list_drones(user_id: CurrentUser) -> list[dict[str, Any]]:
    return [asdict(d) for d in drones.list_drones(user_id)]


@router.post("")
async def save_drone(body: dict[str, Any], user_id: CurrentUser) -> dict[str, Any]:
    try:
        return asdict(drones.upsert(user_id, body, body.get("id")))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{drone_id}")
async def delete_drone(drone_id: str, user_id: CurrentUser) -> dict:
    drones.delete(user_id, _drone(user_id, drone_id).id)
    return {"status": "deleted"}


@router.post("/land-all")
async def land_all(user_id: CurrentUser) -> dict:
    return {"results": await drones.land_all(user_id, "user")}


@router.get("/{drone_id}/status")
async def drone_status(drone_id: str, user_id: CurrentUser) -> dict:
    try:
        return await drones.status(user_id, _drone(user_id, drone_id))
    except DroneError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{drone_id}/fly")
async def fly(drone_id: str, req: FlyRequest, user_id: CurrentUser) -> dict:
    drone = _drone(user_id, drone_id)
    try:
        return {"result": await drones.fly(user_id, drone, req.action, req.amount, "user")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except DroneError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{drone_id}/emergency")
async def emergency(drone_id: str, user_id: CurrentUser) -> dict:
    try:
        return {"result": await drones.emergency(user_id, _drone(user_id, drone_id))}
    except DroneError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
