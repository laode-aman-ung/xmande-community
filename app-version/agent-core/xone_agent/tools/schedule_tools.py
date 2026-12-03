"""Assistant tools for scheduled and proactive tasks (schedules.py).

The Assistant sets them up when the user asks ("every morning at 7 summarize my email and
agenda", "tell me when the training job finishes"); each run later uses read-only tools and
only reports to the user, so creating one needs no Allow click.
"""

from __future__ import annotations

import json
from typing import Any

from .. import schedules
from .base import Tool


class _UserTool(Tool):
    def __init__(self, user_id: int | None = None, provider: str = "ollama", model: str | None = None) -> None:
        self._user_id = user_id
        self._provider = provider
        self._model = model


class ScheduleTaskTool(_UserTool):
    name = "schedule_task"
    description = (
        "Set up a task the Assistant runs on its own later and reports to the user (XMANDE notification, and Telegram "
        "if asked). 'prompt' is the full instruction for that future run, written so it stands alone (e.g. 'Summarize "
        "my unread email and today's tasks in 5 bullet points'). When: kind 'daily' with time HH:MM and optional days "
        "(0=Mon … 6=Sun); kind 'once' with 'at' (local date-time, e.g. 2026-12-01T07:00) for a reminder; kind "
        "'interval' with every_minutes (≥5). For 'tell me when X finishes/changes', use interval with "
        "until_reported=true: the run answers NOTHING until it happens, then reports once and stops. Runs can only "
        "read (email, tasks, notes, web, weather, workstation jobs, home state) — they never send or change anything."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "name": {"type": "string", "description": "Short name, e.g. 'Morning briefing'."},
            "prompt": {"type": "string"},
            "kind": {"type": "string", "enum": ["daily", "once", "interval"]},
            "time": {"type": "string", "description": "daily: HH:MM"},
            "days": {"type": "array", "items": {"type": "integer"}, "description": "daily: weekdays 0=Mon … 6=Sun; omit for every day"},
            "at": {"type": "string", "description": "once: local date-time"},
            "every_minutes": {"type": "integer"},
            "until_reported": {"type": "boolean"},
            "deliver": {"type": "array", "items": {"type": "string", "enum": ["notification", "telegram"]}},
        },
        "required": ["prompt", "kind"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        try:
            s = schedules.upsert(self._user_id, {**arguments, "provider": self._provider, "model": self._model, "id": None})
        except (ValueError, TypeError) as exc:
            return f"Error: {exc}"
        return f"Scheduled '{s.name}': {schedules.describe(s)}; next run {(s.next_run or '—').replace('T', ' ')}. Reports go to: {', '.join(s.deliver)}."


class ListSchedulesTool(_UserTool):
    name = "list_schedules"
    description = "List the user's scheduled tasks: name, when, next run, last result."
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, arguments: dict[str, Any]) -> str:
        items = schedules.list_schedules(self._user_id)
        if not items:
            return "No scheduled tasks."
        return json.dumps(
            {
                "schedules": [
                    {"name": s.name, "id": s.id, "when": schedules.describe(s), "enabled": s.enabled, "next_run": s.next_run, "last_result": s.last_result[:300]}
                    for s in items
                ]
            },
            ensure_ascii=False,
        )


class CancelScheduleTool(_UserTool):
    name = "cancel_schedule"
    description = "Delete one of the user's scheduled tasks (by name or id), when they ask to stop or remove it."
    parameters: dict[str, Any] = {"type": "object", "properties": {"schedule": {"type": "string"}}, "required": ["schedule"]}

    async def run(self, arguments: dict[str, Any]) -> str:
        s = schedules.find(self._user_id, str(arguments.get("schedule", "")))
        if s is None:
            return f"Error: no single scheduled task matches '{arguments.get('schedule')}'. Check list_schedules."
        schedules.delete(self._user_id, s.id)
        return f"Removed the scheduled task '{s.name}'."

