"""FastAPI routes for Cast to TV (cast.py), per signed-in XMANDE user: the user's own clicks."""

from __future__ import annotations

from dataclasses import asdict
from typing import Any

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel

from . import cast
from .identity import CurrentUser

router = APIRouter(prefix="/cast", tags=["cast"])


class StartRequest(BaseModel):
    device: str | None = None
    path: str | None = None
    url: str | None = None
    outview_html: str | None = None
    title: str | None = None
    auto_seconds: float | None = None
    target_minutes: float | None = None
    keep_existing: bool = False
    browser: bool = False


class StopRequest(BaseModel):
    device: str | None = None


class OutViewSyncRequest(BaseModel):
    page: int | None = None
    rx: float | None = None
    ry: float | None = None
    html: str | None = None
    slot_id: str | None = None
    page_html: str | None = None


class ControlRequest(BaseModel):
    action: str
    value: float | None = None


@router.get("/devices")
async def cast_devices(user_id: CurrentUser, refresh: bool = False) -> list[dict[str, Any]]:
    try:
        return [asdict(d) for d in await cast.devices(refresh)]
    except Exception as exc:  # noqa: BLE001 - discovery errors (no network, zeroconf)
        raise HTTPException(status_code=502, detail=f"Couldn't look for TVs: {exc}") from exc


@router.get("")
async def cast_status(user_id: CurrentUser) -> dict[str, Any]:
    sessions = cast.current_all(user_id)
    if not sessions:
        return {"active": False}
    latest = sessions[-1]
    return {
        "active": True,
        **latest.public(),
        "sessions": [s.public() for s in sessions],
    }


@router.post("")
async def start_cast(req: StartRequest, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return await cast.start(
            user_id,
            "user",
            device_ref=req.device,
            path=req.path,
            url=req.url,
            outview_html=req.outview_html,
            title=req.title,
            auto_seconds=req.auto_seconds,
            target_minutes=req.target_minutes,
            keep_existing=req.keep_existing,
            browser=req.browser,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except cast.CastError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/control")
async def control_cast(req: ControlRequest, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return await cast.control(user_id, req.action, "user", req.value)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - the TV dropped the connection
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/outview/sync")
async def sync_outview(req: OutViewSyncRequest, user_id: CurrentUser) -> dict[str, bool]:
    """The viewer moved (page, scroll) or changed (HTML): the TV follows, like the Out-View window."""
    try:
        return {"casting": cast.outview_sync(user_id, req.page, req.rx, req.ry, req.html, req.slot_id, req.page_html)}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/stop")
async def stop_cast(user_id: CurrentUser, req: StopRequest | None = Body(default=None)) -> dict[str, str]:
    return {"result": await cast.stop(user_id, "user", device=req.device if req else None)}
