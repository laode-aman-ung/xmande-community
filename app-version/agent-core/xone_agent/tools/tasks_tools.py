"""Assistant tools for the Tasks app. Local and easy to undo, so they apply directly."""

from __future__ import annotations

from datetime import date
from typing import Any

from .. import tasks_store
from .base import Tool


def _describe(task: tasks_store.Task) -> str:
    due = f" (due {task.due.replace('T', ' ')})" if task.due else ""
    notes = f" — {task.notes}" if task.notes else ""
    return f"[{'x' if task.done else ' '}] {task.title}{due}{notes}"


class AddTaskTool(Tool):
    name = "add_task"
    description = (
        "Add a to-do to the user's Tasks list, optionally with a due date/time (the user gets a "
        "reminder notification then) and notes. Use for 'ingatkan saya...', 'tambah tugas...', "
        "'remind me to...'. Applied immediately — it's local and easy to undo."
    )
    parameters = {
        "type": "object",
        "properties": {
            "title": {"type": "string"},
            "due": {
                "type": "string",
                "description": "Optional local due time: 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM'. Resolve relative dates "
                "('besok', 'tanggal 5') from the current date in the system prompt.",
            },
            "notes": {"type": "string"},
        },
        "required": ["title"],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        try:
            task = tasks_store.add_task(
                self._user_id,
                str(arguments.get("title", "")),
                str(arguments.get("notes") or ""),
                arguments.get("due"),
            )
        except ValueError as exc:
            return f"Error: {exc}"
        return f"Added task: {_describe(task)}"


class ListTasksTool(Tool):
    name = "list_tasks"
    description = (
        "List the user's tasks. 'filter': 'open' (default, not done), 'today' (due today), "
        "'overdue', 'done', or 'all'."
    )
    parameters = {
        "type": "object",
        "properties": {"filter": {"type": "string", "enum": ["open", "today", "overdue", "done", "all"]}},
        "required": [],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        which = arguments.get("filter") or "open"
        today = date.today().isoformat()
        tasks = tasks_store.list_tasks(self._user_id)
        if which == "open":
            tasks = [t for t in tasks if not t.done]
        elif which == "done":
            tasks = [t for t in tasks if t.done]
        elif which == "today":
            tasks = [t for t in tasks if not t.done and t.due and t.due[:10] == today]
        elif which == "overdue":
            tasks = [t for t in tasks if not t.done and t.due and t.due[:10] < today]
        if not tasks:
            return f"No {which} tasks."
        return f"{which.capitalize()} tasks:\n" + "\n".join(_describe(t) for t in tasks)


class CompleteTaskTool(Tool):
    name = "complete_task"
    description = (
        "Mark a task as done by (part of) its title. If no task or several tasks match, stop and "
        "ask the user which one — never guess."
    )
    parameters = {
        "type": "object",
        "properties": {"title": {"type": "string", "description": "The task's title or a distinctive part of it."}},
        "required": ["title"],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        query = str(arguments.get("title") or "")
        matches = [t for t in tasks_store.find_tasks(self._user_id, query) if not t.done]
        if not matches:
            return f"NOT FOUND: no open task matches '{query}'. Ask the user to confirm."
        if len(matches) > 1:
            options = "; ".join(t.title for t in matches)
            return f"AMBIGUOUS: {len(matches)} open tasks match '{query}': {options}. Ask which one."
        task = tasks_store.update_task(self._user_id, matches[0].id, {"done": True})
        return f"Marked done: {task.title if task else matches[0].title}"
