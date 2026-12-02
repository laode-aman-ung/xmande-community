from __future__ import annotations

from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import user_profile
from xone_agent.tools.user_profile_tools import UpdateUserInfoTool


async def test_assistant_keeps_other_info_up_to_date(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    tool = UpdateUserInfoTool(user_id=1)
    assert getattr(UpdateUserInfoTool, "requires_approval", False) is False
    assert "Saved" in await tool.invoke({"mode": "append", "text": "Peneliti kimia komputasi di Gorontalo."})
    assert "Saved" in await tool.invoke({"mode": "append", "text": "Rapat tim tiap Senin jam 9."})
    assert "already" in await tool.invoke({"mode": "append", "text": "Rapat tim tiap Senin jam 9."})
    p = user_profile.load_user_profile(1)
    assert p.notes == "Peneliti kimia komputasi di Gorontalo.\nRapat tim tiap Senin jam 9."
    assert p.notes_updated_by == "assistant" and p.notes_updated_at > 0
    await tool.invoke({"mode": "replace", "text": "Peneliti di Gorontalo. Rapat Senin jam 9."})
    assert user_profile.load_user_profile(1).notes == "Peneliti di Gorontalo. Rapat Senin jam 9."
    assert "Error" in await tool.invoke({"mode": "replace", "text": "x" * 5000})
    assert user_profile.load_user_profile(2).notes == ""  # per user


def test_users_own_edit_is_marked(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    from xone_agent.server import app

    client = TestClient(app)
    res = client.post("/user-profile", json={"notes": "Suka kopi.", "notes_updated_by": "user"}, headers=login_headers(1)).json()
    assert res["notes"] == "Suka kopi." and res["notes_updated_by"] == "user"
    # Saving other fields doesn't touch the "who changed it" mark.
    res = client.post("/user-profile", json={"display_name": "La Ode"}, headers=login_headers(1)).json()
    assert res["notes_updated_by"] == "user"
