"""FastAPI routes for robots (robots.py): the user's own clicks, per signed-in XMANDE user.

The user's buttons run actions directly (they are the user's own decision); stopping is
always allowed. Setup helpers (probe a ROS robot, scan a servo bus, relax, record a pose)
exist only here, never as Assistant tools.
"""

from __future__ import annotations

import asyncio
from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import robot_ros, robot_servo, robots
from .identity import CurrentUser
from .serial_devices import check_port

router = APIRouter(prefix="/robots", tags=["robots"])


class ActionRequest(BaseModel):
    action: str


class ProbeRequest(BaseModel):
    url: str


class ScanRequest(BaseModel):
    port: str
    protocol: str = "lx16a"
    baud_rate: int | None = None


class TorqueRequest(BaseModel):
    on: bool


class PoseRequest(BaseModel):
    name: str
    time_ms: int = 1000


def _robot(user_id: int, robot_id: str) -> robots.Robot:
    robot = robots.find(user_id, robot_id)
    if robot is None:
        raise HTTPException(status_code=404, detail="Robot not found")
    return robot


def _view(user_id: int, robot: robots.Robot) -> dict[str, Any]:
    return {**asdict(robot), **robots.status(user_id, robot)}


@router.get("")
async def list_robots(user_id: CurrentUser) -> list[dict[str, Any]]:
    return [_view(user_id, r) for r in robots.list_robots(user_id)]


@router.post("")
async def save_robot(body: dict[str, Any], user_id: CurrentUser) -> dict[str, Any]:
    try:
        return _view(user_id, robots.upsert(user_id, body, body.get("id")))
    except (ValueError, TypeError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{robot_id}")
async def delete_robot(robot_id: str, user_id: CurrentUser) -> dict:
    robot = _robot(user_id, robot_id)
    if robots.running(user_id, robot):
        raise HTTPException(status_code=409, detail=f"{robot.name} is moving. Stop it first.")
    robots.delete(user_id, robot.id)
    return {"status": "deleted"}


@router.post("/stop-all")
async def stop_all(user_id: CurrentUser) -> dict:
    """The emergency stop button."""
    return {"results": await robots.stop_all(user_id, "user")}


@router.post("/ros/probe")
async def probe_ros(req: ProbeRequest, user_id: CurrentUser) -> dict:
    try:
        return await robot_ros.probe(req.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except robot_ros.RosError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/servo/scan")
async def scan_servos(req: ScanRequest, user_id: CurrentUser) -> dict:
    try:
        port = check_port(req.port)
        if req.protocol not in robot_servo.PROTOCOLS:
            raise ValueError(f"Unknown servo protocol '{req.protocol}'.")
        baud = int(req.baud_rate or robot_servo.DEFAULT_BAUD[req.protocol])
        found = await asyncio.to_thread(robot_servo.scan, port, baud, req.protocol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except robot_servo.ServoError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"port": port, "baud_rate": baud, "protocol": req.protocol, "servos": [{"id": k, "position": v} for k, v in sorted(found.items())]}


@router.get("/{robot_id}")
async def robot_status(robot_id: str, user_id: CurrentUser) -> dict[str, Any]:
    return _view(user_id, _robot(user_id, robot_id))


@router.post("/{robot_id}/action")
async def run_action(robot_id: str, req: ActionRequest, user_id: CurrentUser) -> dict:
    robot = _robot(user_id, robot_id)
    try:
        return {"result": await robots.start_action(user_id, robot, req.action, "user")}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except robots.RobotBusy as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@router.post("/{robot_id}/stop")
async def stop_robot(robot_id: str, user_id: CurrentUser) -> dict:
    robot = _robot(user_id, robot_id)
    try:
        return {"result": await robots.stop(user_id, robot, "user")}
    except Exception as exc:  # noqa: BLE001 - say why the stop didn't reach it
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{robot_id}/torque")
async def torque(robot_id: str, req: TorqueRequest, user_id: CurrentUser) -> dict:
    robot = _robot(user_id, robot_id)
    try:
        return {"result": await robots.set_torque(user_id, robot, req.on)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except robots.RobotBusy as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except robot_servo.ServoError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{robot_id}/pose")
async def record_pose(robot_id: str, req: PoseRequest, user_id: CurrentUser) -> dict[str, Any]:
    robot = _robot(user_id, robot_id)
    try:
        return _view(user_id, await robots.record_pose(user_id, robot, req.name, req.time_ms))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except robots.RobotBusy as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except robot_servo.ServoError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
