"""FastAPI routes for managing per-user MCP server connectors."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .identity import CurrentUser
from .mcp_client import manager
from .mcp_store import (
    McpServerConfig,
    delete_server,
    get_server,
    set_server_enabled,
    slugify_server_id,
    upsert_server,
)

router = APIRouter(prefix="/mcp", tags=["mcp"])


class UpsertMcpServerRequest(BaseModel):
    id: str | None = None
    name: str
    transport: Literal["stdio", "http"] = "stdio"
    enabled: bool = True
    command: str = ""
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    url: str = ""
    headers: dict[str, str] = Field(default_factory=dict)
    connect: bool = True


class ToggleMcpServerRequest(BaseModel):
    enabled: bool


@router.get("/servers")
async def list_mcp_servers(user_id: CurrentUser) -> list[dict[str, Any]]:
    return manager.list_status(user_id)


@router.post("/servers")
async def save_mcp_server(req: UpsertMcpServerRequest, user_id: CurrentUser) -> dict[str, Any]:
    name = req.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Server name is required.")
    if req.transport == "stdio" and not req.command.strip():
        raise HTTPException(status_code=400, detail="stdio MCP server requires 'command'.")
    if req.transport == "http" and not req.url.strip():
        raise HTTPException(status_code=400, detail="http MCP server requires 'url'.")

    sid = slugify_server_id(req.id or name)
    cfg = McpServerConfig(
        id=sid,
        name=name,
        transport=req.transport,
        enabled=req.enabled,
        command=req.command.strip(),
        args=[str(a) for a in req.args],
        env={str(k): str(v) for k, v in req.env.items() if str(k).strip()},
        url=req.url.strip(),
        headers={str(k): str(v) for k, v in req.headers.items() if str(k).strip()},
    )
    saved = upsert_server(user_id, cfg)
    if saved.enabled and req.connect:
        conn = await manager.connect(user_id, saved.id, force_reconnect=True)
    else:
        await manager.disconnect(user_id, saved.id)
        conn = {"status": "disabled" if not saved.enabled else "disconnected", "error": None, "tools": []}
    return {**saved.to_public_dict(), **conn}


@router.patch("/servers/{server_id}")
async def toggle_mcp_server(server_id: str, req: ToggleMcpServerRequest, user_id: CurrentUser) -> dict[str, Any]:
    updated = set_server_enabled(user_id, server_id, req.enabled)
    if updated is None:
        raise HTTPException(status_code=404, detail=f"MCP server '{server_id}' not found.")
    if req.enabled:
        conn = await manager.connect(user_id, server_id, force_reconnect=True)
    else:
        await manager.disconnect(user_id, server_id)
        conn = {"status": "disabled", "error": None, "tools": []}
    return {**updated.to_public_dict(), **conn}


@router.post("/servers/{server_id}/reconnect")
async def reconnect_mcp_server(server_id: str, user_id: CurrentUser) -> dict[str, Any]:
    cfg = get_server(user_id, server_id)
    if cfg is None:
        raise HTTPException(status_code=404, detail=f"MCP server '{server_id}' not found.")
    if not cfg.enabled:
        return {**cfg.to_public_dict(), "status": "disabled", "error": None, "tools": []}
    conn = await manager.connect(user_id, server_id, force_reconnect=True)
    return {**cfg.to_public_dict(), **conn}


@router.delete("/servers/{server_id}")
async def remove_mcp_server(server_id: str, user_id: CurrentUser) -> dict[str, str]:
    await manager.disconnect(user_id, server_id)
    if not delete_server(user_id, server_id):
        raise HTTPException(status_code=404, detail=f"MCP server '{server_id}' not found.")
    return {"status": "deleted"}
