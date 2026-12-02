from __future__ import annotations

import json

import pytest

from xone_agent import user_profile
from xone_agent.tools.user_profile_tools import GetUserProfileTool, UpdateUserProfileTool


def test_user_profile_persistence_and_dynamic_fields(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))

    p = user_profile.update_user_profile(
        1,
        {
            "display_name": "La Ode",
            "role": "Lead Researcher",
            "city": "Gorontalo",
            "language": "Indonesian, concise",
            "preferences": ["prioritize Python", "short answers"],
            "fields": {"github": "@laode", "timezone": "WITA"},
        },
    )
    assert p.display_name == "La Ode"
    assert p.fields == {"github": "@laode", "timezone": "WITA"}

    # Merge update keeps existing fields and removes empty ones
    p2 = user_profile.update_user_profile(1, {"fields": {"timezone": "", "lab": "XONE"}})
    assert p2.fields == {"github": "@laode", "lab": "XONE"}

    # User isolation
    assert user_profile.load_user_profile(2).display_name == ""

    block = user_profile.format_user_profile_prompt_block(1)
    assert "USER PROFILE & PREFERENCES" in block
    assert "La Ode" in block
    assert "lab=XONE" in block


@pytest.mark.asyncio
async def test_user_profile_tools(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    user_profile.update_user_profile(1, {"display_name": "Andi", "city": "Makassar"})

    got = json.loads(await GetUserProfileTool(user_id=1).run())
    assert got["display_name"] == "Andi"
    assert got["city"] == "Makassar"

    staged = json.loads(
        await UpdateUserProfileTool().run(role="CTO", fields={"whatsapp": "+62811111"})
    )
    assert staged["ui_action"] == "update_user_profile"
    assert staged["role"] == "CTO"
    assert staged["fields"]["whatsapp"] == "+62811111"
