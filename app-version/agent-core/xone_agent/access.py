"""Who may call agent-core.

agent-core can read files and run shell commands, and it listens on
127.0.0.1 — which every web page in the user's browser can also reach. So
binding to localhost isn't protection on its own: each request must carry the
per-launch secret the desktop app generates (XONE_AGENT_TOKEN), which a web page
has no way to learn. Without a configured token (agent-core started by hand
for development), requests coming from a web page (they carry an Origin
header) are refused and only non-browser clients like curl or tests get in.

Written as plain ASGI (not BaseHTTPMiddleware) so the streaming /chat
response still stops promptly when the client aborts.
"""

from __future__ import annotations

import hmac
import json
import logging
import os
import re
from typing import Any
from urllib.parse import parse_qs

TOKEN_HEADER = b"x-xmande-token"
LEGACY_TOKEN_HEADER = b"x-xone-token"
# /whatsapp/webhook: Meta's servers call this directly from the public internet and have no
# way to know XONE_AGENT_TOKEN. Trust there comes from HMAC-SHA256 signature verification
# against the user's own WhatsApp App Secret instead (see whatsapp_routes.py) — that check
# runs before any message content is parsed/acted on, which is what keeps this open path
# from being a real opening despite being reachable by any web page, same as every other
# entry here.
_OPEN_PATHS = {"/health", "/whatsapp/webhook"}
# <img>/<video> can't send headers, so only this read-only endpoint also
# accepts the token as a query parameter.
_QUERY_TOKEN_PATHS = {"/fs/file"}

# The desktop app's own pages: the Vite dev server, and file:// in the installed app
# (which browsers report as the "null" origin).
ALLOWED_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173", "null"]


class RedactTokenFilter(logging.Filter):
    """Masks `token=...` in uvicorn access-log lines (the /fs/file query-string token)."""

    _PATTERN = re.compile(r"([?&]token=)[^&\s\"]+")

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(self._PATTERN.sub(r"\1<redacted>", a) if isinstance(a, str) else a for a in record.args)
        return True


def _expected_token() -> str | None:
    return os.environ.get("XONE_AGENT_TOKEN") or None


async def _reject(send: Any, status: int, detail: str) -> None:
    body = json.dumps({"detail": detail}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())],
        }
    )
    await send({"type": "http.response.body", "body": body})


class AgentTokenMiddleware:
    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope["type"] != "http" or scope["method"] == "OPTIONS" or scope["path"] in _OPEN_PATHS:
            await self.app(scope, receive, send)
            return
        headers = dict(scope.get("headers") or [])
        expected = _expected_token()
        if expected is None:
            if b"origin" in headers:
                await _reject(send, 403, "agent-core has no access token configured")
                return
            await self.app(scope, receive, send)
            return
        supplied = (headers.get(TOKEN_HEADER) or headers.get(LEGACY_TOKEN_HEADER) or b"").decode(errors="replace") or None
        is_plugin_ui = scope["method"] == "GET" and scope["path"].startswith("/plugins/") and "/ui/" in scope["path"]
        if supplied is None and (scope["path"] in _QUERY_TOKEN_PATHS or is_plugin_ui):
            supplied = (parse_qs(scope.get("query_string", b"").decode()).get("token") or [None])[0]
        if not supplied or not hmac.compare_digest(supplied, expected):
            await _reject(send, 401, "Missing or invalid XMANDE access token")
            return
        await self.app(scope, receive, send)
