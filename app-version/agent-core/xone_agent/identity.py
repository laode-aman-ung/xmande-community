"""Which XMANDE user a request comes from — proven, not claimed.

Per-user data in agent-core (Telegram session, email account, tasks, expenses)
used to be picked by a `user_id` the caller simply sent along, so anything that
could call agent-core could name any user. Now the caller sends the user's XMANDE
login token (`Authorization: Bearer <jwt>`, the same token xone_server issues at
sign-in) and agent-core asks xone_server whose it is (`GET /auth/me`).

Answers are cached per token for a few minutes, and a previously verified token
keeps working while xone_server is briefly unreachable (restarting, say), so the
desktop doesn't stall on every request.
"""

from __future__ import annotations

import os
import time
from typing import Annotated, Any

import httpx
from fastapi import Depends, HTTPException, Request

SERVER_BASE = os.environ.get("XONE_SERVER_URL", "https://xmande.ladeep.id").rstrip("/")
_RECHECK_AFTER_S = 300
_TIMEOUT_S = 5.0

# token -> (user_id, verified_at)
_cache: dict[str, tuple[int, float]] = {}
# Tests swap this for an httpx.MockTransport.
_transport: httpx.AsyncBaseTransport | None = None


def _bearer(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer":
        return None
    return token.strip() or None


async def user_id_for_token(token: str) -> int:
    cached = _cache.get(token)
    if cached and time.monotonic() - cached[1] < _RECHECK_AFTER_S:
        return cached[0]
    try:
        async with httpx.AsyncClient(base_url=SERVER_BASE, timeout=_TIMEOUT_S, transport=_transport) as client:
            resp = await client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})
    except httpx.HTTPError as exc:
        if cached:
            return cached[0]
        raise HTTPException(status_code=503, detail="Can't reach the XMANDE server to verify your sign-in") from exc
    if resp.status_code == 401:
        _cache.pop(token, None)
        raise HTTPException(status_code=401, detail="Your XMANDE sign-in is invalid or expired — sign in again")
    if resp.status_code != 200:
        if cached:
            return cached[0]
        raise HTTPException(status_code=503, detail=f"XMANDE server couldn't verify your sign-in ({resp.status_code})")
    body: dict[str, Any] = resp.json()
    user_id = int(body["user_id"])
    _cache[token] = (user_id, time.monotonic())
    return user_id


async def current_user_id(request: Request) -> int:
    token = _bearer(request)
    if token is None:
        raise HTTPException(status_code=401, detail="Sign in to XMANDE first (no login token was sent)")
    return await user_id_for_token(token)


def current_login_token(request: Request) -> str | None:
    """The raw login token, for tools that call xone_server on the user's behalf."""
    return _bearer(request)


CurrentUser = Annotated[int, Depends(current_user_id)]
