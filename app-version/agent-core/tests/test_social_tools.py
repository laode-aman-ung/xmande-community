from __future__ import annotations

import httpx
import pytest

from xone_agent.tools.social_tools import ReadConversationTool

_CONTACTS = [
    {"id": 1, "username": "kadiskes", "phone_number": "+6281111", "display_name": "Kadis Kesehatan"},
    {"id": 2, "username": "budi", "phone_number": "+6282222", "display_name": "Budi"},
]
_CHAT = [
    {
        "id": 1,
        "from": "kadiskes",
        "to": "me",
        "content": "Halo, soal kerjasama posyandu ya?",
        "created_at": "2026-01-01T10:00:00",
    },
    {
        "id": 2,
        "from": "me",
        "to": "kadiskes",
        "content": "Betul, kami ingin ajukan proposal.",
        "created_at": "2026-01-01T10:05:00",
    },
]
_INBOX = [
    {
        "id": 1,
        "sender": "kadiskes",
        "recipient": "me",
        "subject": "Proposal kerjasama",
        "body": "Silakan kirim draftnya.",
        "created_at": "2026-01-02T09:00:00",
        "read": True,
    },
]


def _handler(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/contacts":
        return httpx.Response(200, json=_CONTACTS)
    if request.url.path == "/chat/history/kadiskes":
        return httpx.Response(200, json=_CHAT)
    if request.url.path == "/mail/inbox":
        return httpx.Response(200, json=_INBOX)
    if request.url.path == "/mail/sent":
        return httpx.Response(200, json=[])
    return httpx.Response(404, json={"detail": "not found"})


@pytest.mark.asyncio
async def test_read_conversation_matches_by_display_name():
    tool = ReadConversationTool(token="t", transport=httpx.MockTransport(_handler))
    result = await tool.run({"contact": "kadis kesehatan"})
    assert "Kadis Kesehatan" in result
    assert "soal kerjasama posyandu" in result
    assert "Proposal kerjasama" in result


@pytest.mark.asyncio
async def test_read_conversation_no_match():
    tool = ReadConversationTool(token="t", transport=httpx.MockTransport(_handler))
    result = await tool.run({"contact": "nobody"})
    assert "NOT FOUND" in result
    assert "Kadis Kesehatan" in result


_AMBIGUOUS_CONTACTS = [
    {"id": 1, "username": "kadiskes", "phone_number": "+6281111", "display_name": "Kadis Kesehatan"},
    {"id": 2, "username": "kadisdik", "phone_number": "+6282222", "display_name": "Kadis Pendidikan"},
    {"id": 3, "username": "budi", "phone_number": "+6283333", "display_name": "Budi"},
    {"id": 4, "username": "budisan", "phone_number": "+6284444", "display_name": "Budi Santoso"},
]


def _ambiguous_handler(request: httpx.Request) -> httpx.Response:
    if request.url.path == "/contacts":
        return httpx.Response(200, json=_AMBIGUOUS_CONTACTS)
    if request.url.path in ("/mail/inbox", "/mail/sent"):
        return httpx.Response(200, json=[])
    return httpx.Response(200, json=[])


@pytest.mark.asyncio
async def test_read_conversation_ambiguous_match_asks_for_clarification():
    tool = ReadConversationTool(token="t", transport=httpx.MockTransport(_ambiguous_handler))
    result = await tool.run({"contact": "kadis"})
    assert "AMBIGUOUS" in result
    assert "Kadis Kesehatan" in result
    assert "Kadis Pendidikan" in result


@pytest.mark.asyncio
async def test_read_conversation_exact_match_wins_over_partial():
    tool = ReadConversationTool(token="t", transport=httpx.MockTransport(_ambiguous_handler))
    result = await tool.run({"contact": "Budi"})
    assert "AMBIGUOUS" not in result
    assert "Conversation history with Budi (budi)" in result


@pytest.mark.asyncio
async def test_read_conversation_without_contact_lists_all_recent_chats():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/contacts":
            return httpx.Response(
                200,
                json=[
                    {"id": 1, "username": "budi", "display_name": "Budi", "phone_number": "+6281"},
                    {"id": 2, "username": "ani", "display_name": "Ani", "phone_number": "+6282"},
                ],
            )
        if request.url.path == "/chat/history/budi":
            return httpx.Response(
                200,
                json=[{"from": "budi", "to": "me", "content": "Halo, rapat jam 10?", "created_at": "2026-11-27T09:00:00"}],
            )
        if request.url.path == "/chat/history/ani":
            return httpx.Response(
                200,
                json=[{"from": "ani", "to": "me", "content": "Laporan sudah dikirim", "created_at": "2026-11-27T09:30:00"}],
            )
        return httpx.Response(404)

    tool = ReadConversationTool(token="tok", transport=httpx.MockTransport(handler))
    result = await tool.run({})

    assert "Budi" in result
    assert "Halo, rapat jam 10?" in result
    assert "Ani" in result
    assert "Laporan sudah dikirim" in result
