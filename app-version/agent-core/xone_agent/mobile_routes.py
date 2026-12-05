"""FastAPI routes for managing LAN QR pairing and the mobile companion inbox."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from .identity import CurrentUser
from .mobile_bridge import bridge

router = APIRouter(prefix="/mobile", tags=["mobile"])


class PairingStartRequest(BaseModel):
    mode: str = "scan"


@router.get("/pairing/status")
async def pairing_status(user_id: CurrentUser) -> dict:
    return bridge.status(user_id)


@router.post("/pairing/start")
async def pairing_start(req: PairingStartRequest, user_id: CurrentUser) -> dict:
    return bridge.start(user_id, default_mode=req.mode)


@router.post("/pairing/stop")
async def pairing_stop(user_id: CurrentUser) -> dict[str, bool]:
    bridge.stop(user_id)
    return {"active": False}


@router.post("/pairing/trigger")
async def pairing_trigger(req: PairingStartRequest, user_id: CurrentUser) -> dict:
    try:
        if not bridge.status(user_id).get("active"):
            from .usb_bridge import list_adb_devices_sync, pair_adb_mobile

            usb_ready = any(d.state == "device" for d in list_adb_devices_sync())
            if usb_ready:
                await pair_adb_mobile(user_id, mode=req.mode, open_browser=False)
        return bridge.request_capture(user_id, mode=req.mode)
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/inbox")
async def get_inbox(user_id: CurrentUser, mode: str | None = Query(default=None)) -> dict:
    return {"items": bridge.list_inbox(user_id, mode=mode)}


@router.delete("/inbox/{item_id}")
async def delete_inbox_item(item_id: str, user_id: CurrentUser) -> dict[str, bool]:
    if not bridge.clear_item(user_id, item_id):
        raise HTTPException(status_code=404, detail="Item not found")
    return {"deleted": True}
