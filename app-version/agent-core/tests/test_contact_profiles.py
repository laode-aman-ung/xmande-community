from __future__ import annotations

import json

import pytest

from xone_agent import contact_profiles
from xone_agent.tools.social_tools import LookupContactProfileTool, UpsertContactProfileTool


def test_contact_profiles_upsert_merge_and_search(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))

    created = contact_profiles.upsert_profile(
        1,
        {
            "display_name": "Budi Santoso",
            "phone_number": "+628123456789",
            "organization": "PT Riset",
            "tags": ["klien", "riset"],
            "notes": "Minta laporan tiap Jumat",
            "record_interaction": True,
        },
    )
    assert created.id.startswith("cp-")
    assert created.last_interaction_at is not None

    # Updating by matching phone_number merges into the same profile
    updated = contact_profiles.upsert_profile(
        1,
        {
            "phone_number": "+628123456789",
            "email": "budi@riset.id",
            "preferred_channel": "email",
            "fields": {"github": "@budi", "address": "Gorontalo"},
            "last_topic": "Proposal Q4",
        },
    )
    assert updated.id == created.id
    assert updated.display_name == "Budi Santoso"
    assert updated.email == "budi@riset.id"
    assert updated.organization == "PT Riset"
    assert updated.fields == {"github": "@budi", "address": "Gorontalo"}

    # Dynamic field merge & deletion via empty string
    updated2 = contact_profiles.upsert_profile(
        1,
        {"id": created.id, "fields": {"birthday": "1990-05-12", "address": ""}},
    )
    assert updated2.fields == {"github": "@budi", "birthday": "1990-05-12"}
    assert len(contact_profiles.list_profiles(1, query="@budi")) == 1

    # User isolation
    assert contact_profiles.list_profiles(2) == []
    assert len(contact_profiles.list_profiles(1, query="riset")) == 1

    assert contact_profiles.delete_profile(1, created.id) is True
    assert contact_profiles.list_profiles(1) == []


@pytest.mark.asyncio
async def test_contact_profile_tools(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    contact_profiles.upsert_profile(1, {"display_name": "Sari", "telegram": "@sari", "role": "PM"})

    found = json.loads(await LookupContactProfileTool(user_id=1).run(query="Sari"))
    assert len(found["profiles"]) == 1
    assert found["profiles"][0]["telegram"] == "@sari"

    staged = json.loads(
        await UpsertContactProfileTool().run(display_name="Sari", email="sari@xone.id", preferred_channel="telegram")
    )
    assert staged["ui_action"] == "upsert_contact_profile"
    assert staged["email"] == "sari@xone.id"
