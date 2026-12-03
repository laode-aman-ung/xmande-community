"""Tasks (to-dos with optional due time and notes), one JSON file per XMANDE user.

Kept in agent-core (not the renderer's localStorage) so the Assistant's tools can
read and change the same list the Tasks app shows. Due values are local time,
"YYYY-MM-DD" or "YYYY-MM-DDTHH:MM".
"""

from __future__ import annotations

import json
import re
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from .paths import data_dir, user_scope

_lock = threading.Lock()
_DUE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})(?:[T ](\d{1,2}):(\d{2}))?$")


@dataclass
class Task:
    id: str
    title: str
    notes: str = ""
    due: str | None = None
    done: bool = False
    reminded: bool = False
    created_at: float = field(default_factory=time.time)


def normalize_due(raw: str | None) -> str | None:
    """Canonical "YYYY-MM-DD" / "YYYY-MM-DDTHH:MM", or raise ValueError."""
    if raw is None or not str(raw).strip():
        return None
    match = _DUE_RE.match(str(raw).strip())
    if not match:
        raise ValueError(f"Invalid due '{raw}': use YYYY-MM-DD or YYYY-MM-DDTHH:MM.")
    date, hour, minute = match.groups()
    datetime.strptime(date, "%Y-%m-%d")  # rejects impossible dates like 2026-02-30
    if hour is None:
        return date
    if int(hour) > 23 or int(minute) > 59:
        raise ValueError(f"Invalid time in due '{raw}'.")
    return f"{date}T{int(hour):02d}:{minute}"


def _file(user_id: int | None) -> Path:
    return data_dir() / f"tasks_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Task]:
    path = _file(user_id)
    if not path.is_file():
        return []
    try:
        return [Task(**item) for item in json.loads(path.read_text(encoding="utf-8"))]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, tasks: list[Task]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(t) for t in tasks], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def _sort_key(task: Task) -> tuple[bool, str, float]:
    return (task.done, task.due or "9999", task.created_at)


def list_tasks(user_id: int | None) -> list[Task]:
    with _lock:
        return sorted(_load(user_id), key=_sort_key)


def add_task(user_id: int | None, title: str, notes: str = "", due: str | None = None) -> Task:
    title = title.strip()
    if not title:
        raise ValueError("A task needs a title.")
    task = Task(id=uuid.uuid4().hex[:12], title=title, notes=notes.strip(), due=normalize_due(due))
    with _lock:
        tasks = _load(user_id)
        tasks.append(task)
        _save(user_id, tasks)
    return task


_EDITABLE = {"title", "notes", "due", "done", "reminded"}


def update_task(user_id: int | None, task_id: str, changes: dict[str, Any]) -> Task | None:
    with _lock:
        tasks = _load(user_id)
        for task in tasks:
            if task.id != task_id:
                continue
            for key, value in changes.items():
                if key not in _EDITABLE:
                    continue
                if key == "due":
                    value = normalize_due(value)
                    task.reminded = False  # a new due time deserves a new reminder
                setattr(task, key, value)
            _save(user_id, tasks)
            return task
    return None


def delete_task(user_id: int | None, task_id: str) -> bool:
    with _lock:
        tasks = _load(user_id)
        remaining = [t for t in tasks if t.id != task_id]
        if len(remaining) == len(tasks):
            return False
        _save(user_id, remaining)
        return True


def find_tasks(user_id: int | None, query: str) -> list[Task]:
    q = query.strip().lower()
    return [t for t in list_tasks(user_id) if q and q in t.title.lower()]
