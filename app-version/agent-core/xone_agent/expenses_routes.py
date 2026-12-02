"""REST endpoints backing the Expenses app."""

from __future__ import annotations

from dataclasses import asdict
from datetime import date
from typing import Any

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import expenses_store
from .identity import CurrentUser

router = APIRouter(prefix="/expenses")


@router.get("")
async def list_expenses(user_id: CurrentUser, month: str | None = None) -> list[dict[str, Any]]:
    return [asdict(e) for e in expenses_store.list_expenses(user_id, month)]


@router.get("/summary")
async def summary(user_id: CurrentUser, month: str | None = None) -> dict[str, Any]:
    return expenses_store.summarize(user_id, month or date.today().isoformat()[:7])


class ExpenseCreate(BaseModel):
    amount: float
    category: str = ""
    note: str = ""
    date: str | None = None


@router.post("")
async def create_expense(req: ExpenseCreate, user_id: CurrentUser) -> dict[str, Any]:
    try:
        return asdict(expenses_store.add_expense(user_id, req.amount, req.category, req.note, req.date))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.delete("/{expense_id}")
async def delete_expense(expense_id: str, user_id: CurrentUser) -> dict[str, str]:
    if not expenses_store.delete_expense(user_id, expense_id):
        raise HTTPException(status_code=404, detail="Expense not found")
    return {"status": "deleted"}
