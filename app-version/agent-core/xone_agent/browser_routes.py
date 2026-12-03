"""HTTP long-poll routes for the Electron Browser bridge (per verified XMANDE user)."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from pydantic import BaseModel

from .browser_bridge import bridge
from .identity import CurrentUser

router = APIRouter(prefix="/browser", tags=["browser"])


class CommandResultRequest(BaseModel):
    ok: bool = True
    result: Any = None
    error: str | None = None


@router.get("/commands/next")
async def next_browser_command(user_id: CurrentUser, wait_s: float = 25.0) -> dict[str, Any]:
    clamped_wait = max(0.1, min(wait_s, 30.0))
    cmd = await bridge.next_command(user_id, wait_s=clamped_wait)
    if cmd is None:
        return {"command": None}
    return {
        "command": {
            "id": cmd.id,
            "action": cmd.action,
            "payload": cmd.payload,
        }
    }


@router.post("/commands/{command_id}/result")
async def submit_browser_result(
    command_id: str,
    req: CommandResultRequest,
    user_id: CurrentUser,
) -> dict[str, Any]:
    delivered = bridge.submit_result(
        user_id,
        command_id,
        ok=req.ok,
        result=req.result,
        error=req.error,
    )
    return {"accepted": delivered}
