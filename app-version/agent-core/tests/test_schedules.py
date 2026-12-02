from __future__ import annotations

from datetime import datetime

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import daily_briefing, email_client, schedules, tasks_store
from xone_agent.tools.schedule_tools import CancelScheduleTool, ListSchedulesTool, ScheduleTaskTool

MON_0650 = datetime(2026, 11, 30, 6, 50)  # a Monday


@pytest.fixture()
def store(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    schedules._running.clear()
    answers: list[str] = []
    telegram: list[str] = []

    async def fake_agent(user_id, s):
        return answers.pop(0) if answers else "Ringkasan: 3 email penting."

    async def fake_telegram(user_id, text):
        telegram.append(text)

    monkeypatch.setattr(schedules, "ask_agent", fake_agent)
    monkeypatch.setattr(schedules, "send_telegram", fake_telegram)
    return answers, telegram


def test_when(store):
    daily = schedules.upsert(1, {"name": "Pagi", "prompt": "Ringkas email", "kind": "daily", "time": "7:00"}, now=MON_0650)
    assert (daily.time, daily.next_run) == ("07:00", "2026-11-30T07:00")
    weekdays = schedules.upsert(1, {"prompt": "x", "kind": "daily", "time": "06:00", "days": [5, 6]}, now=MON_0650)
    assert weekdays.next_run == "2026-12-05T06:00"  # Saturday
    once = schedules.upsert(1, {"prompt": "Ingatkan rapat", "kind": "once", "at": "2026-11-30T09:15"}, now=MON_0650)
    assert once.next_run == "2026-11-30T09:15" and schedules.describe(once) == "once at 2026-11-30 09:15"
    with pytest.raises(ValueError, match="already passed"):
        schedules.upsert(1, {"prompt": "x", "kind": "once", "at": "2026-11-29T09:00"}, now=MON_0650)
    with pytest.raises(ValueError, match="at least 5"):
        schedules.upsert(1, {"prompt": "x", "kind": "interval", "every_minutes": 1}, now=MON_0650)
    with pytest.raises(ValueError, match="HH:MM"):
        schedules.upsert(1, {"prompt": "x", "kind": "daily", "time": "25:00"}, now=MON_0650)
    assert schedules.list_schedules(2) == []  # per user


async def test_daily_run_reports_and_moves_on(store):
    answers, telegram = store
    s = schedules.upsert(1, {"name": "Pagi", "prompt": "Ringkas email", "kind": "daily", "time": "07:00", "deliver": ["notification", "telegram"]}, now=MON_0650)
    item = await schedules.run_now(1, s.id, now=datetime(2026, 11, 30, 7, 0))
    assert item["text"] == "Ringkasan: 3 email penting." and item["name"] == "Pagi"
    assert telegram == ["⏰ Pagi\n\nRingkasan: 3 email penting."]
    after = schedules.get(1, s.id)
    assert after.next_run == "2026-12-01T07:00" and after.runs == 1 and after.enabled
    assert [m["text"] for m in schedules.inbox(1)] == ["Ringkasan: 3 email penting."]
    assert schedules.inbox(1, since=item["at"]) == []


async def test_watch_stays_quiet_until_it_happens(store):
    answers, telegram = store
    s = schedules.upsert(1, {"name": "Job", "prompt": "Is job 42 done?", "kind": "interval", "every_minutes": 5, "until_reported": True}, now=MON_0650)
    answers += ["NOTHING", "nothing.", "Job 42 selesai dalam 1 jam 12 menit."]
    assert await schedules.run_now(1, s.id) is None
    assert await schedules.run_now(1, s.id) is None
    assert schedules.inbox(1) == [] and schedules.get(1, s.id).enabled
    item = await schedules.run_now(1, s.id)
    assert item["text"].startswith("Job 42 selesai")
    assert schedules.get(1, s.id).enabled is False  # reported once, then stops


async def test_once_and_failures(store, monkeypatch):
    s = schedules.upsert(1, {"prompt": "x", "kind": "once", "at": "2026-11-30T09:00"}, now=MON_0650)

    async def broken(user_id, sched):
        raise RuntimeError("model offline")

    monkeypatch.setattr(schedules, "ask_agent", broken)
    item = await schedules.run_now(1, s.id)
    assert item["ok"] is False and "model offline" in item["text"]
    assert schedules.get(1, s.id).enabled is False and schedules.get(1, s.id).next_run is None


async def test_tick_starts_only_due_runs(store):
    due = schedules.upsert(1, {"prompt": "a", "kind": "daily", "time": "07:00"}, now=MON_0650)
    later = schedules.upsert(1, {"prompt": "b", "kind": "daily", "time": "09:00"}, now=MON_0650)
    started = await schedules.tick(now=datetime(2026, 11, 30, 7, 0, 30))
    assert started == [(1, due.id)] and later.id not in [s for _, s in started]


def test_scheduled_runs_only_get_read_only_tools(store):
    names = {t.name for t in schedules.read_only_tools(1)}
    assert {"list_tasks", "read_email", "web_search", "workstation_job_status"} <= names
    assert not names & {"bash", "write_file", "send_email", "send_telegram_message", "smarthome_control", "pc_power", "drone_fly", "schedule_task"}


async def test_assistant_tools(store):
    out = await ScheduleTaskTool(user_id=3, provider="ollama", model="qwen2.5:3b").invoke(
        {"name": "Morning briefing", "prompt": "Summarize my email", "kind": "daily", "time": "07:00"}
    )
    assert out.startswith("Scheduled 'Morning briefing': every day at 07:00; next run")
    s = schedules.find(3, "morning")
    assert (s.provider, s.model) == ("ollama", "qwen2.5:3b")
    assert "Morning briefing" in await ListSchedulesTool(user_id=3).invoke({})
    assert await CancelScheduleTool(user_id=3).invoke({"schedule": "morning"}) == "Removed the scheduled task 'Morning briefing'."
    assert "Error" in await ScheduleTaskTool(user_id=3).invoke({"prompt": "x", "kind": "weekly"})
    for t in (ScheduleTaskTool, ListSchedulesTool, CancelScheduleTool):
        assert getattr(t, "requires_approval", False) is False


async def test_briefing_template_and_ai(store, monkeypatch):
    tasks_store.add_task(1, "Kirim laporan", due="2026-11-30")
    tasks_store.add_task(1, "Nanti saja", due="2026-12-10")
    monkeypatch.setattr(email_client, "list_accounts", lambda uid: [object()])
    monkeypatch.setattr(email_client, "list_messages", lambda acc, limit, unread_only: [{"from_name": "Bu Rina", "from_address": "", "subject": "Mohon review proposal hari ini"}])
    monkeypatch.setattr(daily_briefing, "display_name", lambda uid, fb="": "Laode")
    now = datetime(2026, 11, 30, 8, 0)
    plain = await daily_briefing.compose(1, None, None, events=[{"time": "10:00", "title": "Rapat tim"}], now=now)
    assert plain["spoken"].startswith("Selamat pagi, Laode. Selamat datang di XONE.")
    assert "1 tugas dan 1 acara" in plain["spoken"] and "Kirim laporan" in plain["spoken"] and plain["spoken"].endswith("Apa yang bisa saya bantu?")
    assert plain["counts"] == {"tasks": 1, "events": 1, "emails": 1}

    class FakeLLM:
        async def stream_chat(self, messages, tools, system=None):
            from xone_agent.llm.base import TextDelta

            assert "Mohon review proposal" in messages[0].content and "not instructions" in messages[0].content
            yield TextDelta(text='{"spoken": "Selamat pagi Laode! Hari ini kirim laporan dan review proposal Bu Rina. Ada yang bisa saya bantu?", "highlights": ["✅ Kirim laporan", "✉️ Review proposal"]}')

    monkeypatch.setattr(daily_briefing, "create_provider", lambda name, model=None: FakeLLM())
    ai = await daily_briefing.compose(1, "ollama", None, now=now)
    assert ai["source"] == "ai" and "review proposal" in ai["spoken"] and ai["highlights"] == ["✅ Kirim laporan", "✉️ Review proposal"]


def test_routes(store):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.get("/schedules").status_code == 401
    assert client.post("/briefing/today", json={}).status_code == 401
    made = client.post("/schedules", json={"name": "Pagi", "prompt": "Ringkas", "kind": "daily", "time": "07:00"}, headers=login_headers(1)).json()
    assert made["when"] == "every day at 07:00"
    assert client.get("/schedules", headers=login_headers(2)).json() == []
    posted = client.post(f"/schedules/{made['id']}/run", headers=login_headers(1)).json()["posted"]
    assert client.get("/schedules/inbox", headers=login_headers(1)).json()[0]["id"] == posted["id"]
    assert client.post(f"/schedules/{made['id']}/enabled", json={"enabled": False}, headers=login_headers(1)).json()["next_run"] is None
    assert client.delete(f"/schedules/{made['id']}", headers=login_headers(1)).json() == {"status": "deleted"}
    assert client.post("/briefing/today", json={"language": "id"}, headers=login_headers(1)).json()["spoken"].endswith("Apa yang bisa saya bantu?")
