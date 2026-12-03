"""Simple expense log, one JSON file per XMANDE user. Amounts are plain numbers in the
user's own currency (the app shows Rupiah); dates are local "YYYY-MM-DD"."""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import date, datetime
from pathlib import Path
from typing import Any

from .paths import data_dir, user_scope

_lock = threading.Lock()
DEFAULT_CATEGORY = "Lainnya"


@dataclass
class Expense:
    id: str
    amount: float
    category: str = DEFAULT_CATEGORY
    note: str = ""
    date: str = field(default_factory=lambda: date.today().isoformat())
    created_at: float = field(default_factory=time.time)


def _file(user_id: int | None) -> Path:
    return data_dir() / f"expenses_{user_scope(user_id)}.json"


def _load(user_id: int | None) -> list[Expense]:
    path = _file(user_id)
    if not path.is_file():
        return []
    try:
        return [Expense(**item) for item in json.loads(path.read_text(encoding="utf-8"))]
    except (ValueError, TypeError):
        return []


def _save(user_id: int | None, items: list[Expense]) -> None:
    path = _file(user_id)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps([asdict(e) for e in items], ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


def _validate_date(raw: str | None) -> str:
    if not raw:
        return date.today().isoformat()
    return datetime.strptime(raw.strip()[:10], "%Y-%m-%d").date().isoformat()


def add_expense(
    user_id: int | None, amount: float, category: str = "", note: str = "", on: str | None = None
) -> Expense:
    value = float(amount)
    if value <= 0:
        raise ValueError("Amount must be greater than zero.")
    expense = Expense(
        id=uuid.uuid4().hex[:12],
        amount=round(value, 2),
        category=category.strip() or DEFAULT_CATEGORY,
        note=note.strip(),
        date=_validate_date(on),
    )
    with _lock:
        items = _load(user_id)
        items.append(expense)
        _save(user_id, items)
    return expense


def list_expenses(user_id: int | None, month: str | None = None) -> list[Expense]:
    """Newest first; `month` is "YYYY-MM" to filter."""
    with _lock:
        items = _load(user_id)
    if month:
        items = [e for e in items if e.date.startswith(month)]
    return sorted(items, key=lambda e: (e.date, e.created_at), reverse=True)


def delete_expense(user_id: int | None, expense_id: str) -> bool:
    with _lock:
        items = _load(user_id)
        remaining = [e for e in items if e.id != expense_id]
        if len(remaining) == len(items):
            return False
        _save(user_id, remaining)
        return True


def summarize(user_id: int | None, month: str) -> dict[str, Any]:
    items = list_expenses(user_id, month)
    by_category: dict[str, float] = defaultdict(float)
    for e in items:
        by_category[e.category] += e.amount
    return {
        "month": month,
        "total": round(sum(e.amount for e in items), 2),
        "count": len(items),
        "by_category": dict(sorted(by_category.items(), key=lambda kv: -kv[1])),
    }
