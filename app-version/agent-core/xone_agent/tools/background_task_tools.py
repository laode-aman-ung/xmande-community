"""Agent tools for monitoring, waiting on, and cancelling background tasks."""

from __future__ import annotations

import json
from typing import Any

from .. import background_tasks
from .base import Tool


class WaitBackgroundTasksTool(Tool):
    name = "wait_background_tasks"
    description = (
        "Block until one or more background tasks (started via bash or invoke_subagent with "
        "background=true) finish (or timeout_s elapses), then return their status and outputs. "
        "Use this only when you actually need to wait for completion before continuing. For a "
        "quick progress check on a task that's still running — e.g. the user asks to see how a "
        "simulation is going — use list_background_tasks instead: it returns immediately with "
        "whatever has printed so far, without blocking or touching the running task."
    )
    parameters = {
        "type": "object",
        "properties": {
            "task_ids": {
                "type": "array",
                "items": {"type": "string"},
                "description": "List of task_id strings to wait for.",
            },
            "wait_all": {
                "type": "boolean",
                "description": "If true (default), wait for all listed tasks; if false, return when any one finishes.",
            },
            "timeout_s": {"type": "number", "description": "Max seconds to wait (default 30)."},
        },
        "required": ["task_ids"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        task_ids = [str(t) for t in (arguments.get("task_ids") or []) if str(t).strip()]
        if not task_ids:
            return "Error: missing required argument 'task_ids'."
        wait_all = bool(arguments.get("wait_all", True))
        timeout_s = max(0.5, min(300.0, float(arguments.get("timeout_s") or 30.0)))
        tasks = await background_tasks.wait_tasks(task_ids, wait_all=wait_all, timeout_s=timeout_s)
        return json.dumps({"tasks": [t.to_dict() for t in tasks]}, indent=2)


class ListBackgroundTasksTool(Tool):
    name = "list_background_tasks"
    description = (
        "List background tasks in the current session with their status, elapsed time, and "
        "recent output (updated live as a running task prints, not just once it finishes). The "
        "right tool for 'how's it going?' / progress-check requests: read-only, returns "
        "immediately, and never pauses, blocks, or affects a still-running task."
    )
    parameters = {
        "type": "object",
        "properties": {
            "include_completed": {"type": "boolean", "description": "Include finished tasks (default true)."},
        },
    }

    def __init__(self, session_key: str = "") -> None:
        self._session_key = session_key

    async def run(self, arguments: dict[str, Any]) -> str:
        include_completed = bool(arguments.get("include_completed", True))
        tasks = background_tasks.list_tasks(session_key=self._session_key, include_completed=include_completed)
        return json.dumps({"tasks": [t.to_dict(snippet_only=True) for t in tasks]}, indent=2)


class CancelBackgroundTaskTool(Tool):
    name = "cancel_background_task"
    description = "Cancel a running background task by its task_id."
    parameters = {
        "type": "object",
        "properties": {"task_id": {"type": "string"}},
        "required": ["task_id"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        tid = str(arguments.get("task_id") or "").strip()
        if not tid:
            return "Error: missing required argument 'task_id'."
        ok = await background_tasks.cancel_task(tid)
        return json.dumps({"cancelled": ok, "task_id": tid})
