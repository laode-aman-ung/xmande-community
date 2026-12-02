from __future__ import annotations

from conftest import login_headers

from datetime import date, timedelta

import pytest
from fastapi.testclient import TestClient

from xone_agent import expenses_store, tasks_store
from xone_agent.tools.expenses_tools import AddExpenseTool, ExpenseSummaryTool
from xone_agent.tools.tasks_tools import AddTaskTool, CompleteTaskTool, ListTasksTool


@pytest.fixture(autouse=True)
def _data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))


def test_normalize_due():
    assert tasks_store.normalize_due("2026-12-05") == "2026-12-05"
    assert tasks_store.normalize_due("2026-12-05 7:30") == "2026-12-05T07:30"
    assert tasks_store.normalize_due("") is None
    for bad in ("5 Desember", "2026-02-30", "2026-12-05T25:00"):
        with pytest.raises(ValueError):
            tasks_store.normalize_due(bad)


def test_tasks_are_per_user_and_sorted():
    tasks_store.add_task(1, "Bayar listrik", due="2026-12-05")
    tasks_store.add_task(1, "Beli beras", due="2026-12-01T09:00")
    tasks_store.add_task(2, "Tugas user lain")
    titles = [t.title for t in tasks_store.list_tasks(1)]
    assert titles == ["Beli beras", "Bayar listrik"]
    assert [t.title for t in tasks_store.list_tasks(2)] == ["Tugas user lain"]


def test_update_due_resets_reminder_and_delete():
    task = tasks_store.add_task(1, "Rapat", due="2026-12-01T09:00")
    tasks_store.update_task(1, task.id, {"reminded": True})
    updated = tasks_store.update_task(1, task.id, {"due": "2026-12-02T10:00"})
    assert updated and updated.due == "2026-12-02T10:00" and updated.reminded is False
    assert tasks_store.delete_task(1, task.id)
    assert not tasks_store.delete_task(1, task.id)


@pytest.mark.asyncio
async def test_task_tools():
    assert "Added task" in await AddTaskTool(user_id=7).run({"title": "Bayar listrik", "due": date.today().isoformat()})
    await AddTaskTool(user_id=7).run({"title": "Bayar air", "due": (date.today() - timedelta(days=1)).isoformat()})
    assert "Invalid due" in await AddTaskTool(user_id=7).run({"title": "x", "due": "besok"})
    today = await ListTasksTool(user_id=7).run({"filter": "today"})
    assert "Bayar listrik" in today and "Bayar air" not in today
    assert "Bayar air" in await ListTasksTool(user_id=7).run({"filter": "overdue"})
    assert "AMBIGUOUS" in await CompleteTaskTool(user_id=7).run({"title": "bayar"})
    assert "Marked done" in await CompleteTaskTool(user_id=7).run({"title": "listrik"})
    assert "NOT FOUND" in await CompleteTaskTool(user_id=7).run({"title": "listrik"})


def test_tasks_routes():
    from xone_agent.server import app

    client = TestClient(app)
    created = client.post("/tasks", json={"title": "Servis motor", "due": "2026-12-10"}, headers=login_headers(3)).json()
    assert client.post("/tasks", json={"title": "x", "due": "nanti"}, headers=login_headers(3)).status_code == 400
    done = client.patch(f"/tasks/{created['id']}", headers=login_headers(3), json={"done": True}).json()
    assert done["done"] is True
    cleared = client.patch(f"/tasks/{created['id']}", headers=login_headers(3), json={"clear_due": True}).json()
    assert cleared["due"] is None
    assert [t["title"] for t in client.get("/tasks", headers=login_headers(3)).json()] == ["Servis motor"]
    assert client.delete(f"/tasks/{created['id']}", headers=login_headers(3)).status_code == 200


def test_expenses_store_and_summary():
    expenses_store.add_expense(1, 50000, "Belanja", "sayur", "2026-11-03")
    expenses_store.add_expense(1, 25000, "Makan", "", "2026-11-04")
    expenses_store.add_expense(1, 10000, "", "", "2026-10-30")
    with pytest.raises(ValueError):
        expenses_store.add_expense(1, 0)
    s = expenses_store.summarize(1, "2026-11")
    assert s["total"] == 75000 and s["count"] == 2
    assert list(s["by_category"]) == ["Belanja", "Makan"]
    assert expenses_store.list_expenses(1, "2026-10")[0].category == expenses_store.DEFAULT_CATEGORY


@pytest.mark.asyncio
async def test_expense_tools_and_routes():
    out = await AddExpenseTool(user_id=4).run({"amount": 1500000, "category": "Tagihan", "note": "listrik"})
    assert "Rp1.500.000" in out
    summary = await ExpenseSummaryTool(user_id=4).run({})
    assert "Tagihan: Rp1.500.000" in summary

    from xone_agent.server import app

    client = TestClient(app)
    assert client.post("/expenses", json={"amount": -5}, headers=login_headers(4)).status_code == 400
    assert client.get("/expenses/summary", headers=login_headers(4)).json()["total"] == 1500000
