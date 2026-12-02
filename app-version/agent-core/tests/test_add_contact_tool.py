from __future__ import annotations

import pytest

from xone_agent.tools.social_tools import AddContactTool


@pytest.mark.asyncio
async def test_add_contact_tool_returns_confirmation_message():
    msg = await AddContactTool().run(phone_number="+628123456789", display_name="Budi")
    assert "Budi" in msg
    assert "+628123456789" in msg
