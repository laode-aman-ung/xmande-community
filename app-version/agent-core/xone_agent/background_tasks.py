"""Background Task Manager for async bash commands and parallel subagents."""

from __future__ import annotations

import asyncio
import threading
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any

_MAX_OUTPUT_CHARS = 30_000
_LOCK = threading.Lock()


@dataclass
class BackgroundTask:
    task_id: str
    kind: str  # "bash" | "subagent"
    label: str
    session_key: str = ""
    status: str = "running"  # "running" | "completed" | "failed" | "cancelled" | "timed_out"
    created_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    exit_code: int | None = None
    output: str = ""
    error: str | None = None
    notified: bool = False
    done_event: asyncio.Event = field(default_factory=asyncio.Event)
    asyncio_task: asyncio.Task[Any] | None = None
    process: asyncio.subprocess.Process | None = None

    def to_dict(self, *, snippet_only: bool = False) -> dict[str, Any]:
        text = self.output[-1200:] if snippet_only and len(self.output) > 1200 else self.output
        return {
            "task_id": self.task_id,
            "kind": self.kind,
            "label": self.label,
            "status": self.status,
            "exit_code": self.exit_code,
            "output": text,
            "error": self.error,
            "elapsed_s": round((self.finished_at or time.time()) - self.created_at, 2),
        }


_TASKS: dict[str, BackgroundTask] = {}


def start_bash_background(
    command: str,
    *,
    cwd: str | None = None,
    timeout_s: int = 120,
    session_key: str = "",
) -> BackgroundTask:
    tid = f"bg-{uuid.uuid4().hex[:8]}"
    task_obj = BackgroundTask(task_id=tid, kind="bash", label=command[:100], session_key=session_key)
    with _LOCK:
        _TASKS[tid] = task_obj

    def _append_output(text: str) -> None:
        # Grows as the command prints, not just once at the end — so a still-running task
        # (an MD simulation that can take tens of minutes) can be peeked at live via
        # list_background_tasks, instead of only showing anything once it finishes.
        with _LOCK:
            task_obj.output += text
            if len(task_obj.output) > _MAX_OUTPUT_CHARS:
                task_obj.output = task_obj.output[-_MAX_OUTPUT_CHARS:]

    async def _drain_live(stream: asyncio.StreamReader | None, prefix: str = "") -> None:
        if stream is None:
            return
        while True:
            line = await stream.readline()
            if not line:
                break
            text = line.decode(errors="replace")
            _append_output(f"{prefix}{text}" if prefix else text)

    async def _runner() -> None:
        try:
            proc = await asyncio.create_subprocess_shell(
                command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
                cwd=cwd or None,
            )
            task_obj.process = proc
            try:
                await asyncio.wait_for(
                    asyncio.gather(
                        _drain_live(proc.stdout),
                        _drain_live(proc.stderr, "[stderr] "),
                        proc.wait(),
                    ),
                    timeout=timeout_s,
                )
                task_obj.exit_code = proc.returncode
                task_obj.status = "completed" if proc.returncode == 0 else "failed"
            except asyncio.TimeoutError:
                proc.kill()
                await proc.wait()
                task_obj.status = "timed_out"
                task_obj.error = f"Timed out after {timeout_s}s"
        except asyncio.CancelledError:
            if task_obj.process and task_obj.process.returncode is None:
                task_obj.process.kill()
                await task_obj.process.wait()
            task_obj.status = "cancelled"
            raise
        except Exception as exc:  # noqa: BLE001
            task_obj.status = "failed"
            task_obj.error = str(exc)
        finally:
            task_obj.finished_at = time.time()
            task_obj.done_event.set()

    task_obj.asyncio_task = asyncio.create_task(_runner())
    return task_obj


def start_subagent_background(
    coro_factory: Callable[[], Awaitable[str]],
    *,
    role: str,
    session_key: str = "",
) -> BackgroundTask:
    tid = f"bg-{uuid.uuid4().hex[:8]}"
    task_obj = BackgroundTask(task_id=tid, kind="subagent", label=role, session_key=session_key)
    with _LOCK:
        _TASKS[tid] = task_obj

    async def _runner() -> None:
        try:
            result = await coro_factory()
            task_obj.output = result[:_MAX_OUTPUT_CHARS]
            task_obj.exit_code = 0
            task_obj.status = "completed"
        except asyncio.CancelledError:
            task_obj.status = "cancelled"
            raise
        except Exception as exc:  # noqa: BLE001
            task_obj.status = "failed"
            task_obj.error = str(exc)
        finally:
            task_obj.finished_at = time.time()
            task_obj.done_event.set()

    task_obj.asyncio_task = asyncio.create_task(_runner())
    return task_obj


def list_tasks(*, session_key: str = "", include_completed: bool = True) -> list[BackgroundTask]:
    with _LOCK:
        items = list(_TASKS.values())
    out: list[BackgroundTask] = []
    for t in items:
        if session_key and t.session_key and t.session_key != session_key:
            continue
        if not include_completed and t.status != "running":
            continue
        out.append(t)
    out.sort(key=lambda t: t.created_at, reverse=True)
    return out


async def wait_tasks(
    task_ids: list[str],
    *,
    wait_all: bool = True,
    timeout_s: float = 30.0,
) -> list[BackgroundTask]:
    with _LOCK:
        targets = [_TASKS[tid] for tid in task_ids if tid in _TASKS]
    if not targets:
        return []

    pending = [asyncio.create_task(t.done_event.wait()) for t in targets]
    try:
        await asyncio.wait(
            pending,
            timeout=timeout_s,
            return_when=asyncio.ALL_COMPLETED if wait_all else asyncio.FIRST_COMPLETED,
        )
    finally:
        for p in pending:
            if not p.done():
                p.cancel()
    return targets


async def cancel_task(task_id: str) -> bool:
    with _LOCK:
        t = _TASKS.get(task_id)
    if t is None:
        return False
    if t.asyncio_task and not t.asyncio_task.done():
        t.asyncio_task.cancel()
        try:
            await t.asyncio_task
        except (asyncio.CancelledError, Exception):  # noqa: BLE001
            pass
    t.status = "cancelled"
    t.finished_at = t.finished_at or time.time()
    t.done_event.set()
    return True


async def write_stdin(task_id: str, data: bytes, *, session_key: str = "") -> bool:
    """Write bytes (e.g. a sudo password + newline) straight to a running task's process
    stdin — used by request_secret's 'stdin' purpose so a secret the user types reaches the
    exact subprocess waiting on it without ever passing through the model's context. Scoped to
    the caller's own session_key so one user's secret can't be aimed at another's task by id."""
    with _LOCK:
        t = _TASKS.get(task_id)
    if t is None or (session_key and t.session_key and t.session_key != session_key):
        return False
    # The subprocess is spawned from a separate asyncio task created moments before this is
    # typically called; give it a brief window to actually start if it hasn't set .process yet,
    # rather than failing a perfectly valid write just because of scheduling order.
    for _ in range(20):
        if t.process is not None or t.status != "running":
            break
        await asyncio.sleep(0.05)
    proc = t.process
    if proc is None or proc.stdin is None or proc.stdin.is_closing():
        return False
    try:
        proc.stdin.write(data)
        await proc.stdin.drain()
    except (ConnectionError, OSError):
        return False
    return True


def drain_completed_notifications(session_key: str = "") -> list[BackgroundTask]:
    with _LOCK:
        items = [
            t
            for t in _TASKS.values()
            if (not session_key or not t.session_key or t.session_key == session_key)
            and t.status != "running"
            and not t.notified
        ]
        for t in items:
            t.notified = True
    return items
