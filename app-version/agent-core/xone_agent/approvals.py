"""Interactive tool approval gating (Manual mode) and AskUserQuestion waiter registry."""

from __future__ import annotations

import asyncio
import threading
import uuid
from typing import Any

GATED_TOOLS = frozenset({"bash", "write_file", "edit_file", "launch_app", "stop_app", "run_in_terminal"})

_LOCK = threading.Lock()
_PENDING_APPROVALS: dict[str, asyncio.Future[dict[str, Any]]] = {}
_PENDING_QUESTIONS: dict[str, asyncio.Future[dict[str, Any]]] = {}
_PENDING_SECRETS: dict[str, asyncio.Future[str | None]] = {}
_SESSION_ALLOWLIST: dict[str, set[str]] = {}


def is_tool_allowed_in_session(session_key: str, tool_name: str) -> bool:
    if not session_key:
        return False
    with _LOCK:
        return tool_name in _SESSION_ALLOWLIST.get(session_key, set())


def allow_tool_for_session(session_key: str, tool_name: str) -> None:
    if not session_key:
        return
    with _LOCK:
        _SESSION_ALLOWLIST.setdefault(session_key, set()).add(tool_name)


def create_approval_waiter() -> tuple[str, asyncio.Future[dict[str, Any]]]:
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[dict[str, Any]] = loop.create_future()
    aid = f"apr-{uuid.uuid4().hex[:10]}"
    with _LOCK:
        _PENDING_APPROVALS[aid] = fut
    return aid, fut


def resolve_approval(approval_id: str, *, approved: bool, always: bool = False, session_key: str = "", tool_name: str = "") -> bool:
    with _LOCK:
        fut = _PENDING_APPROVALS.pop(approval_id, None)
    if always and approved and session_key and tool_name:
        allow_tool_for_session(session_key, tool_name)
    if fut is None or fut.done():
        return False
    fut.get_loop().call_soon_threadsafe(fut.set_result, {"approved": approved, "always": always})
    return True


def create_question_waiter() -> tuple[str, asyncio.Future[dict[str, Any]]]:
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[dict[str, Any]] = loop.create_future()
    qid = f"ask-{uuid.uuid4().hex[:10]}"
    with _LOCK:
        _PENDING_QUESTIONS[qid] = fut
    return qid, fut


def resolve_question(question_id: str, answers: dict[str, Any]) -> bool:
    with _LOCK:
        fut = _PENDING_QUESTIONS.pop(question_id, None)
    if fut is None or fut.done():
        return False
    fut.get_loop().call_soon_threadsafe(fut.set_result, answers)
    return True


def create_secret_waiter() -> tuple[str, asyncio.Future[str | None]]:
    """A one-time waiter for a secret (password, API key, ...) the model asked the user to type
    into a dedicated masked field — never the normal chat box. The value only ever reaches
    whichever code awaits this future directly (see agent.py's request_secret handling); it is
    never logged, never put in a tool result, and this registry drops its own reference the
    moment resolve_secret is called, so it isn't held anywhere longer than necessary."""
    loop = asyncio.get_running_loop()
    fut: asyncio.Future[str | None] = loop.create_future()
    sid = f"sec-{uuid.uuid4().hex[:10]}"
    with _LOCK:
        _PENDING_SECRETS[sid] = fut
    return sid, fut


def resolve_secret(request_id: str, value: str | None) -> bool:
    """value is None when the user declined/cancelled the prompt instead of typing something."""
    with _LOCK:
        fut = _PENDING_SECRETS.pop(request_id, None)
    if fut is None or fut.done():
        return False
    fut.get_loop().call_soon_threadsafe(fut.set_result, value)
    return True
