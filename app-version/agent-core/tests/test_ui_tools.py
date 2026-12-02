from __future__ import annotations

import pytest

from xone_agent.tools.ui_tools import (
    AddCalendarEventTool,
    ComposeChatMessageTool,
    ComposeMailTool,
    OpenAppTool,
    OpenFileTool,
    SetAlarmTool,
    SetTimerTool,
    ShowDocumentTool,
    ShowMapTool,
    UpdateStepsTool,
)


@pytest.mark.asyncio
async def test_show_map_without_origin():
    result = await ShowMapTool().run({"destination": "Mall Gorontalo"})
    assert "Mall Gorontalo" in result
    assert "current location" in result


@pytest.mark.asyncio
async def test_show_map_with_origin():
    result = await ShowMapTool().run({"destination": "Mall Gorontalo", "origin": "Bandara Jalaluddin"})
    assert "Bandara Jalaluddin" in result
    assert "Mall Gorontalo" in result


@pytest.mark.asyncio
async def test_show_document():
    result = await ShowDocumentTool().run(
        {"title": "Surat Permohonan Kerjasama", "content_markdown": "# Surat\n\nIsi surat."}
    )
    assert "Surat Permohonan Kerjasama" in result


@pytest.mark.asyncio
async def test_open_app_with_peer():
    result = await OpenAppTool().run({"app": "chat", "peer": "budi"})
    assert "chat" in result
    assert "budi" in result


@pytest.mark.asyncio
async def test_open_app_without_peer():
    result = await OpenAppTool().run({"app": "settings"})
    assert "settings" in result


@pytest.mark.asyncio
async def test_open_file():
    result = await OpenFileTool().run({"app": "pdf", "path": "C:/docs/invoice.pdf"})
    assert "invoice.pdf" in result
    assert "pdf" in result


@pytest.mark.asyncio
async def test_add_calendar_event():
    result = await AddCalendarEventTool().run(
        {"title": "Rapat kerjasama", "date": "2026-02-01", "time": "10:00"}
    )
    assert "Rapat kerjasama" in result
    assert "2026-02-01" in result
    assert "10:00" in result


@pytest.mark.asyncio
async def test_set_alarm():
    result = await SetAlarmTool().run({"time": "07:00", "label": "Bangun"})
    assert "07:00" in result
    assert "Bangun" in result


@pytest.mark.asyncio
async def test_set_timer():
    result = await SetTimerTool().run({"minutes": 10})
    assert "10-minute" in result


@pytest.mark.asyncio
async def test_compose_mail_is_not_sent_automatically():
    result = await ComposeMailTool().run({"to": "kadiskes", "subject": "Proposal", "body": "Isi."})
    assert "kadiskes" in result
    assert "review and send" in result


@pytest.mark.asyncio
async def test_compose_chat_message_is_not_sent_automatically():
    result = await ComposeChatMessageTool().run({"to": "budi", "content": "Halo"})
    assert "budi" in result
    assert "review and send" in result


@pytest.mark.asyncio
async def test_update_steps_status_only_has_no_reason():
    result = await UpdateStepsTool().run(
        {"steps": [{"title": "Step 1", "status": "done"}, {"title": "Step 2", "status": "in_progress"}]}
    )
    assert "2 step(s)" in result
    assert "Reason:" not in result


@pytest.mark.asyncio
async def test_update_steps_revision_note_is_echoed():
    result = await UpdateStepsTool().run(
        {
            "steps": [{"title": "New step found mid-task", "status": "pending"}],
            "revision_note": "berberine needs GAFF2, adding a parameterization step",
        }
    )
    assert "Reason: berberine needs GAFF2, adding a parameterization step" in result
