"""The actuator activity log: every action XMANDE takes on a device, per XMANDE user.

Who asked (the Assistant, or the user's own click), when, on which actuator, and what
happened — shown under "Recent activity" in the Actuators popup. Kept to the last
LOG_LIMIT entries.
"""

from __future__ import annotations

import json
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

from .paths import data_dir, user_scope

LOG_LIMIT = 200
Source = Literal["assistant", "user"]

_lock = threading.Lock()


@dataclass
class LogEntry:
    at: float
    actuator: str
    action: str
    value: Any
    source: Source
    ok: bool
    result: str


def _log_file(user_id: int | None) -> Path:
    return data_dir() / f"actuator_log_{user_scope(user_id)}.json"


def _load(path: Path) -> list[dict[str, Any]]:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else []
    except ValueError:
        return []


def read_log(user_id: int | None, limit: int = 50) -> list[dict[str, Any]]:
    """Newest first."""
    with _lock:
        entries = _load(_log_file(user_id))
    return list(reversed(entries))[:limit]


def write_log(user_id: int | None, entry: LogEntry) -> None:
    path = _log_file(user_id)
    with _lock:
        entries = (_load(path) + [asdict(entry)])[-LOG_LIMIT:]
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(entries, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)


def record(user_id: int | None, actuator: str, action: str, value: Any, source: Source, ok: bool, result: str) -> None:
    write_log(user_id, LogEntry(time.time(), actuator, action, value, source, ok, result))
