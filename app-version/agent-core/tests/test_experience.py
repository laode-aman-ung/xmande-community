from __future__ import annotations

import json

import pytest

from xone_agent import experience
from xone_agent.tools.device_tools import GetPreferredActuatorsTool


def test_experience_records_and_ranks_preferred_first(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))

    experience.record_outcome("printer", "Canon LBP", label="Canon LBP", success=True, context="a.pdf")
    experience.record_outcome("printer", "HP LaserJet", label="HP LaserJet", success=True, context="b.pdf")
    experience.record_outcome("printer", "HP LaserJet", label="HP LaserJet", success=True, context="c.pdf")

    ranked = experience.rank_items(
        "printer",
        [
            {"name": "Epson Inkjet"},
            {"name": "Canon LBP"},
            {"name": "HP LaserJet"},
        ],
        "name",
    )
    assert [r["name"] for r in ranked] == ["HP LaserJet", "Canon LBP", "Epson Inkjet"]
    assert ranked[0]["preferred"] is True
    assert ranked[1]["preferred"] is False
    assert ranked[2]["preferred"] is False


def test_experience_prompt_block_and_clear(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    assert experience.format_experience_prompt_block() == ""

    experience.record_outcome("workstation", "ws-1", label="Lab GPU", success=True, context="train.py")
    block = experience.format_experience_prompt_block()
    assert "PREFERRED ACTUATORS FROM PAST EXPERIENCE" in block
    assert "Lab GPU" in block

    removed = experience.clear_experience("workstation", "ws-1")
    assert removed == 1
    assert experience.format_experience_prompt_block() == ""


@pytest.mark.asyncio
async def test_get_preferred_actuators_tool(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    experience.record_outcome("smarthome", "light.desk", label="Desk Lamp", success=True)
    res = json.loads(await GetPreferredActuatorsTool().run())
    assert res["preferred"]["smarthome"][0]["target_id"] == "light.desk"
