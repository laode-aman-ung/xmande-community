"""Per-user command bridge between agent-core tools and the Electron Browser <webview>.

The Browser app lives in the Electron renderer (BrowserView.tsx), which holds
the user's live <webview> with their logged-in web sessions. When an Assistant
tool (read_page, list_form_fields, fill_form) needs to inspect or fill the open
page, it calls `bridge.execute(user_id, action, payload)` here.

BrowserView long-polls `GET /browser/commands/next` (authenticated with both
X-XMANDE-Token and the user's XMANDE login token), executes the command on the
<webview>, and posts the result to `POST /browser/commands/{id}/result`.
Everything is strictly scoped by `user_id` so one XMANDE user can never touch
another user's Browser session.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass, field
from typing import Any


class BrowserNotOpenError(RuntimeError):
    """Raised when the user does not have an active XMANDE Browser bridge."""


class BrowserCommandError(RuntimeError):
    """Raised when the Browser failed to execute a command or timed out."""


@dataclass
class BrowserCommand:
    id: str
    action: str
    payload: dict[str, Any] = field(default_factory=dict)


@dataclass
class _UserBridgeState:
    queue: asyncio.Queue[BrowserCommand] = field(default_factory=asyncio.Queue)
    pending: dict[str, asyncio.Future[Any]] = field(default_factory=dict)
    active_pollers: int = 0
    last_seen: float = 0.0


# Consider a bridge connected if a poller is currently waiting OR polled very
# recently (covers the brief millisecond gap between one poll returning and the
# next poll starting).
_RECENT_POLL_GRACE_S = 5.0


class BrowserBridge:
    def __init__(self) -> None:
        self._users: dict[int, _UserBridgeState] = {}

    def _state(self, user_id: int) -> _UserBridgeState:
        state = self._users.get(user_id)
        if state is None:
            state = _UserBridgeState()
            self._users[user_id] = state
        return state

    def is_connected(self, user_id: int) -> bool:
        state = self._users.get(user_id)
        if state is None:
            return False
        if state.active_pollers > 0:
            return True
        return (time.monotonic() - state.last_seen) <= _RECENT_POLL_GRACE_S

    async def execute(
        self,
        user_id: int,
        action: str,
        payload: dict[str, Any] | None = None,
        *,
        timeout_s: float = 15.0,
        connect_timeout_s: float = 0.0,
    ) -> Any:
        """Run `action` in the user's Browser. With `connect_timeout_s`, waits that long for
        the Browser to connect first (the desktop opens the Browser app when the Assistant
        calls open_page, and its first poll takes a moment)."""
        deadline = time.monotonic() + connect_timeout_s
        while not self.is_connected(user_id) and time.monotonic() < deadline:
            await asyncio.sleep(0.2)
        if not self.is_connected(user_id):
            raise BrowserNotOpenError(
                "XMANDE Browser is not open yet. Ask the user to open the Browser app and load the page first."
            )
        state = self._state(user_id)
        cmd_id = uuid.uuid4().hex
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[Any] = loop.create_future()
        state.pending[cmd_id] = fut
        await state.queue.put(BrowserCommand(id=cmd_id, action=action, payload=payload or {}))
        try:
            return await asyncio.wait_for(fut, timeout=timeout_s)
        except asyncio.TimeoutError as exc:
            raise BrowserCommandError(
                f"Timed out waiting for XMANDE Browser to respond to '{action}'."
            ) from exc
        finally:
            state.pending.pop(cmd_id, None)

    async def next_command(self, user_id: int, *, wait_s: float = 25.0) -> BrowserCommand | None:
        state = self._state(user_id)
        state.active_pollers += 1
        state.last_seen = time.monotonic()
        try:
            return await asyncio.wait_for(state.queue.get(), timeout=wait_s)
        except asyncio.TimeoutError:
            return None
        finally:
            state.active_pollers = max(0, state.active_pollers - 1)
            state.last_seen = time.monotonic()

    def submit_result(
        self,
        user_id: int,
        command_id: str,
        *,
        ok: bool,
        result: Any = None,
        error: str | None = None,
    ) -> bool:
        state = self._users.get(user_id)
        if state is None:
            return False
        state.last_seen = time.monotonic()
        fut = state.pending.get(command_id)
        if fut is None or fut.done():
            return False
        if ok:
            fut.set_result(result)
        else:
            fut.set_exception(BrowserCommandError(error or "Browser command failed"))
        return True

    def reset(self) -> None:
        """Clear all state (for tests)."""
        for state in self._users.values():
            for fut in state.pending.values():
                if not fut.done():
                    fut.cancel()
        self._users.clear()


bridge = BrowserBridge()
