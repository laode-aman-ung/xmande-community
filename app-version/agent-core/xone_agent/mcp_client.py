"""Live MCP client connection manager for XMANDE connectors.

Manages per-(user_id, server_id) MCP ClientSessions over stdio (local commands
like npx/uvx/python) and Streamable HTTP / SSE (remote MCP endpoints).
Connections are established lazily when the Assistant runs or when the user
clicks Test/Refresh in Settings, and cleanly torn down on disconnect or server
shutdown.
"""

from __future__ import annotations

import asyncio
import logging
import os
import shutil
from contextlib import AsyncExitStack
from dataclasses import dataclass, field
from typing import Any

from mcp import ClientSession
from mcp.client.sse import sse_client
from mcp.client.stdio import StdioServerParameters, stdio_client
from mcp.client.streamable_http import create_mcp_http_client, streamable_http_client

from .mcp_store import McpServerConfig, get_server, list_servers

logger = logging.getLogger(__name__)

_CONNECT_TIMEOUT_S = 20.0
_CALL_TIMEOUT_S = 60.0

# Friendlier wording than the raw FileNotFoundError ("[WinError 2] The system cannot find
# the file specified") a missing command otherwise surfaces as, for the runtimes XMANDE's own
# connector presets rely on (see SettingsView's QUICK_CONNECTORS).
_MISSING_COMMAND_HELP: dict[str, str] = {
    "npx": "Node.js isn't installed on this computer (or isn't on PATH). Install it from https://nodejs.org, then try Connect again.",
    "node": "Node.js isn't installed on this computer (or isn't on PATH). Install it from https://nodejs.org, then try Connect again.",
    "uvx": "uv isn't installed on this computer (or isn't on PATH). Install it from https://docs.astral.sh/uv/, then try Connect again.",
    "uv": "uv isn't installed on this computer (or isn't on PATH). Install it from https://docs.astral.sh/uv/, then try Connect again.",
    "python": "Python isn't installed on this computer, or isn't on PATH.",
    "python3": "Python isn't installed on this computer, or isn't on PATH.",
    "rclone": "rclone isn't installed on this computer (or isn't on PATH). Install it from https://rclone.org/install/ (version 1.76.0+), then try Connect again.",
}


def _missing_command_message(command: str) -> str:
    hint = _MISSING_COMMAND_HELP.get(command.strip().lower())
    if hint:
        return hint
    return f"'{command}' isn't installed on this computer, or isn't on PATH."


@dataclass
class DiscoveredMcpTool:
    server_id: str
    server_name: str
    name: str
    description: str
    input_schema: dict[str, Any]
    # The server marks the tool as only reading (MCP `readOnlyHint`). Anything else may act
    # on the outside world (post, create, delete), so XMANDE asks the user first.
    read_only: bool = False


@dataclass
class _LiveSession:
    config: McpServerConfig
    stack: AsyncExitStack
    session: ClientSession
    tools: list[DiscoveredMcpTool] = field(default_factory=list)


class McpManager:
    def __init__(self) -> None:
        self._sessions: dict[tuple[int, str], _LiveSession] = {}
        self._errors: dict[tuple[int, str], str] = {}
        self._locks: dict[tuple[int, str], asyncio.Lock] = {}

    def _lock(self, key: tuple[int, str]) -> asyncio.Lock:
        lock = self._locks.get(key)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[key] = lock
        return lock

    async def _open_session(self, cfg: McpServerConfig) -> _LiveSession:
        stack = AsyncExitStack()
        try:
            if cfg.transport == "stdio":
                if not cfg.command:
                    raise ValueError("MCP stdio server requires a non-empty 'command'.")
                if shutil.which(cfg.command) is None:
                    raise RuntimeError(_missing_command_message(cfg.command))
                merged_env = {**os.environ, **cfg.env} if cfg.env else None
                params = StdioServerParameters(command=cfg.command, args=list(cfg.args), env=merged_env)
                read_stream, write_stream = await stack.enter_async_context(stdio_client(params))
            else:
                if not cfg.url:
                    raise ValueError("MCP HTTP server requires a non-empty 'url'.")
                read_stream, write_stream = await self._open_http_streams(stack, cfg)

            session = await stack.enter_async_context(ClientSession(read_stream, write_stream))
            await asyncio.wait_for(session.initialize(), timeout=_CONNECT_TIMEOUT_S)
            listed = await asyncio.wait_for(session.list_tools(), timeout=_CONNECT_TIMEOUT_S)
            tools = []
            for t in listed.tools or []:
                raw_schema = getattr(t, "input_schema", None) or getattr(t, "inputSchema", None)
                schema = dict(raw_schema) if isinstance(raw_schema, dict) else {"type": "object", "properties": {}}
                tools.append(
                    DiscoveredMcpTool(
                        server_id=cfg.id,
                        server_name=cfg.name,
                        name=t.name,
                        description=t.description or "",
                        input_schema=schema,
                        read_only=bool(getattr(getattr(t, "annotations", None), "read_only_hint", False)),
                    )
                )
            return _LiveSession(config=cfg, stack=stack, session=session, tools=tools)
        except Exception:
            await stack.aclose()
            raise

    async def _open_http_streams(
        self, stack: AsyncExitStack, cfg: McpServerConfig
    ) -> tuple[Any, Any]:
        """Try modern Streamable HTTP first, falling back to legacy SSE."""
        headers = dict(cfg.headers) if cfg.headers else None
        try:
            http_client = await stack.enter_async_context(create_mcp_http_client(headers=headers))
            streams = await stack.enter_async_context(
                streamable_http_client(cfg.url, http_client=http_client)
            )
            return streams[0], streams[1]
        except Exception as streamable_exc:  # noqa: BLE001
            # Cleanly retry with legacy SSE on a fresh sub-stack if Streamable HTTP isn't supported.
            logger.debug("Streamable HTTP failed for %s (%s); trying SSE fallback", cfg.url, streamable_exc)
            streams = await stack.enter_async_context(sse_client(cfg.url, headers=headers))
            return streams[0], streams[1]

    async def connect(
        self,
        user_id: int,
        server_id: str,
        *,
        force_reconnect: bool = False,
        server_cfg: McpServerConfig | None = None,
    ) -> dict[str, Any]:
        cfg = server_cfg or get_server(user_id, server_id)
        if cfg is None:
            return {"status": "missing", "error": f"Unknown MCP server '{server_id}'.", "tools": []}
        key = (user_id, server_id)
        async with self._lock(key):
            existing = self._sessions.get(key)
            if existing is not None and not force_reconnect:
                return {
                    "status": "connected",
                    "error": None,
                    "tools": [{"name": t.name, "description": t.description} for t in existing.tools],
                }
            if existing is not None:
                self._sessions.pop(key, None)
                try:
                    await existing.stack.aclose()
                except Exception:  # noqa: BLE001
                    pass
            try:
                live = await self._open_session(cfg)
                self._sessions[key] = live
                self._errors.pop(key, None)
                return {
                    "status": "connected",
                    "error": None,
                    "tools": [{"name": t.name, "description": t.description} for t in live.tools],
                }
            except Exception as exc:  # noqa: BLE001
                err = str(exc) or type(exc).__name__
                self._errors[key] = err
                return {"status": "error", "error": err, "tools": []}

    async def disconnect(self, user_id: int, server_id: str) -> None:
        key = (user_id, server_id)
        async with self._lock(key):
            live = self._sessions.pop(key, None)
            self._errors.pop(key, None)
            if live is not None:
                try:
                    await live.stack.aclose()
                except Exception:  # noqa: BLE001
                    pass

    async def call_tool(
        self,
        user_id: int,
        server_id: str,
        tool_name: str,
        arguments: dict[str, Any],
    ) -> str:
        key = (user_id, server_id)
        live = self._sessions.get(key)
        if live is None:
            status = await self.connect(user_id, server_id)
            if status["status"] != "connected":
                return f"MCP server '{server_id}' is not connected: {status['error']}"
            live = self._sessions.get(key)
            if live is None:
                return f"MCP server '{server_id}' could not be reached."

        try:
            result = await asyncio.wait_for(
                live.session.call_tool(tool_name, arguments=arguments),
                timeout=_CALL_TIMEOUT_S,
            )
        except asyncio.TimeoutError:
            return f"MCP tool '{tool_name}' on '{server_id}' timed out after {int(_CALL_TIMEOUT_S)}s."
        except Exception as exc:  # noqa: BLE001
            # Drop the broken session so the next call reconnects cleanly.
            await self.disconnect(user_id, server_id)
            self._errors[key] = str(exc)
            return f"MCP tool error ({server_id}/{tool_name}): {exc}"

        parts: list[str] = []
        for block in getattr(result, "content", None) or []:
            btype = getattr(block, "type", "")
            if btype == "text":
                parts.append(str(getattr(block, "text", "")))
            elif btype == "image":
                mime = getattr(block, "mime_type", None) or getattr(block, "mimeType", "image")
                parts.append(f"[Image content: {mime}]")
            elif btype == "resource":
                res = getattr(block, "resource", None)
                text = getattr(res, "text", None) if res is not None else None
                uri = getattr(res, "uri", "") if res is not None else ""
                parts.append(text if text else f"[Resource: {uri}]")
            else:
                parts.append(str(block))
        text_out = "\n".join(p for p in parts if p).strip()
        is_error = bool(getattr(result, "is_error", False) or getattr(result, "isError", False))
        if is_error:
            return f"MCP tool returned error ({server_id}/{tool_name}): {text_out or 'unknown error'}"
        return text_out or "(MCP tool returned empty output.)"

    async def discover_enabled_tools(
        self,
        user_id: int,
        extra_servers: list[McpServerConfig] | None = None,
    ) -> list[DiscoveredMcpTool]:
        """Return all tools across enabled MCP servers for this user (connecting lazily)."""
        servers = [s for s in list_servers(user_id) if s.enabled]
        if extra_servers:
            servers.extend(s for s in extra_servers if s.enabled)
        if not servers:
            return []
        await asyncio.gather(
            *(self.connect(user_id, s.id, force_reconnect=False, server_cfg=s) for s in servers),
            return_exceptions=True,
        )
        discovered: list[DiscoveredMcpTool] = []
        for s in servers:
            live = self._sessions.get((user_id, s.id))
            if live is not None:
                discovered.extend(live.tools)
        return discovered

    def list_status(self, user_id: int) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for cfg in list_servers(user_id):
            key = (user_id, cfg.id)
            live = self._sessions.get(key)
            if not cfg.enabled:
                status = "disabled"
                error = None
                tools: list[dict[str, str]] = []
            elif live is not None:
                status = "connected"
                error = None
                tools = [{"name": t.name, "description": t.description} for t in live.tools]
            elif key in self._errors:
                status = "error"
                error = self._errors[key]
                tools = []
            else:
                status = "disconnected"
                error = None
                tools = []
            out.append({
                **cfg.to_public_dict(),
                "status": status,
                "error": error,
                "tools": tools,
            })
        return out

    async def shutdown_all(self) -> None:
        keys = list(self._sessions.keys())
        for user_id, server_id in keys:
            await self.disconnect(user_id, server_id)
        self._errors.clear()


manager = McpManager()
