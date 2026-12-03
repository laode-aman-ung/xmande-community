"""FastAPI routes for connected cars (cars.py), per signed-in XMANDE user. The user's own clicks."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import cars
from .identity import CurrentUser

router = APIRouter(prefix="/cars", tags=["cars"])


class CarRequest(BaseModel):
    name: str
    entities: list[str]
    id: str | None = None


class ActionRequest(BaseModel):
    action: str


def _car(user_id: int, car_id: str) -> cars.Car:
    car = cars.find(user_id, car_id)
    if car is None:
        raise HTTPException(status_code=404, detail="Car not found")
    return car


def _view(car: cars.Car) -> dict[str, Any]:
    return {**asdict(car), "actions": {a: cars.risk_of(a) for a in cars.available_actions(car)}}


@router.get("")
async def list_cars(user_id: CurrentUser) -> list[dict[str, Any]]:
    return [_view(c) for c in cars.list_cars(user_id)]


@router.get("/candidates")
async def candidates(user_id: CurrentUser) -> dict:
    try:
        return {"cars": await cars.candidates(user_id)}
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("")
async def save_car(req: CarRequest, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return _view(cars.upsert(user_id, req.name, req.entities, req.id))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{car_id}")
async def delete_car(car_id: str, user_id: CurrentUser) -> dict:
    if not cars.delete(user_id, _car(user_id, car_id).id):
        raise HTTPException(status_code=404, detail="Car not found")
    return {"status": "deleted"}


@router.get("/{car_id}/status")
async def car_status(car_id: str, user_id: CurrentUser) -> dict:
    car = _car(user_id, car_id)
    try:
        st = await cars.status(user_id, car)
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {**st, "text": cars.format_status(st)}


@router.post("/{car_id}/action")
async def car_action(car_id: str, req: ActionRequest, user_id: CurrentUser) -> dict:
    car = _car(user_id, car_id)
    try:
        return {"result": await cars.run_action(user_id, car, req.action, "user")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
