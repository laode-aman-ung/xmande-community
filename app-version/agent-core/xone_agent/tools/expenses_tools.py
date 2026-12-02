"""Assistant tools for the Expenses app. Local and easy to undo, so they apply directly."""

from __future__ import annotations

from datetime import date
from typing import Any

from .. import expenses_store
from .base import Tool


def _rupiah(value: float) -> str:
    return "Rp" + f"{value:,.0f}".replace(",", ".")


class AddExpenseTool(Tool):
    name = "add_expense"
    description = (
        "Record an expense in the user's Expenses log, e.g. 'catat belanja 50 ribu' → amount 50000, "
        "category 'Belanja'. Convert spoken amounts ('50 ribu', '1,5 juta') to a plain number. "
        "Applied immediately — it's local and easy to undo."
    )
    parameters = {
        "type": "object",
        "properties": {
            "amount": {"type": "number"},
            "category": {
                "type": "string",
                "description": "Short category, e.g. Makan, Transportasi, Belanja, Tagihan, Kesehatan, Hiburan, Lainnya.",
            },
            "note": {"type": "string"},
            "date": {"type": "string", "description": "YYYY-MM-DD; omit for today."},
        },
        "required": ["amount"],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        try:
            e = expenses_store.add_expense(
                self._user_id,
                arguments.get("amount", 0),
                str(arguments.get("category") or ""),
                str(arguments.get("note") or ""),
                arguments.get("date"),
            )
        except (ValueError, TypeError) as exc:
            return f"Error: {exc}"
        return f"Recorded {_rupiah(e.amount)} ({e.category}) on {e.date}" + (f": {e.note}" if e.note else ".")


class ExpenseSummaryTool(Tool):
    name = "expense_summary"
    description = "Summarize the user's expenses for a month (total and per category), plus the latest entries."
    parameters = {
        "type": "object",
        "properties": {"month": {"type": "string", "description": "YYYY-MM; omit for the current month."}},
        "required": [],
    }

    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id

    async def run(self, arguments: dict[str, Any]) -> str:
        month = str(arguments.get("month") or date.today().isoformat()[:7])
        s = expenses_store.summarize(self._user_id, month)
        if not s["count"]:
            return f"No expenses recorded for {month}."
        lines = [f"Expenses {month}: total {_rupiah(s['total'])} over {s['count']} entries."]
        lines += [f"- {cat}: {_rupiah(v)}" for cat, v in s["by_category"].items()]
        latest = expenses_store.list_expenses(self._user_id, month)[:5]
        lines.append("Latest: " + "; ".join(f"{e.date} {_rupiah(e.amount)} {e.category} {e.note}".strip() for e in latest))
        return "\n".join(lines)
