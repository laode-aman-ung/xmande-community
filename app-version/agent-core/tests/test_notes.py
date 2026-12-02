from __future__ import annotations

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import notes_store
from xone_agent.server import app
from xone_agent.tools.notes_tools import AddNoteTool, SearchNotesTool


@pytest.fixture(autouse=True)
def data_dir(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)


def test_store_orders_pinned_then_latest_and_searches():
    a = notes_store.add_note(1, "Belanja", "telur, beras")
    b = notes_store.add_note(1, "", "Kode WiFi kantor ada di laci")
    notes_store.update_note(1, a.id, {"pinned": True})
    assert [n.id for n in notes_store.list_notes(1)] == [a.id, b.id]
    assert [n.id for n in notes_store.list_notes(1, "WIFI")] == [b.id]
    assert notes_store.list_notes(2) == []  # another XONE user's notes are separate


def test_store_validates():
    with pytest.raises(ValueError):
        notes_store.add_note(1, "  ", "   ")
    with pytest.raises(ValueError):
        notes_store.add_note(1, "x", "y", color="neon")
    with pytest.raises(PermissionError):
        notes_store.list_notes(None)


def test_routes_are_per_user():
    client = TestClient(app)
    created = client.post("/notes", json={"title": "Ide", "text": "aplikasi XONE", "color": "yellow"}, headers=login_headers(1))
    assert created.status_code == 200
    note_id = created.json()["id"]
    assert client.get("/notes", headers=login_headers(2)).json() == []
    assert client.patch(f"/notes/{note_id}", json={"pinned": True}, headers=login_headers(2)).status_code == 404
    pinned = client.patch(f"/notes/{note_id}", json={"pinned": True, "text": "aplikasi XONE v2"}, headers=login_headers(1)).json()
    assert pinned["pinned"] is True and pinned["text"] == "aplikasi XONE v2" and pinned["color"] == "yellow"
    assert client.get("/notes", params={"q": "v2"}, headers=login_headers(1)).json()[0]["id"] == note_id
    assert client.patch(f"/notes/{note_id}", json={"color": "neon"}, headers=login_headers(1)).status_code == 400
    assert client.delete(f"/notes/{note_id}", headers=login_headers(1)).status_code == 200
    assert client.get("/notes").status_code == 401


async def test_assistant_tools():
    out = await AddNoteTool(user_id=3).run({"title": "Resep", "text": "nasi goreng:\n- bawang\n- kecap"})
    assert out.startswith("Saved to Keep: Resep")
    assert "bawang" in await SearchNotesTool(user_id=3).run({"query": "kecap"})
    assert "No Keep notes match" in await SearchNotesTool(user_id=3).run({"query": "pizza"})
    assert "Error" in await AddNoteTool(user_id=3).run({"text": "  "})
