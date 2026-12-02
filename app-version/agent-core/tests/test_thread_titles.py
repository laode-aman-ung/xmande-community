from __future__ import annotations

import pytest

from xone_agent import thread_titles


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("Presentasi bahaya narkoba", "Presentasi bahaya narkoba"),
        ('Title: "Laptop lambat."', "Laptop lambat"),
        ("Judul: **Email rapat ke Budi**", "Email rapat ke Budi"),
        ("<think>user wants a title…</think>\nRename photos by EXIF date", "Rename photos by EXIF date"),
        ("RenameJPGsByExifDate", "Rename JPGs By Exif Date"),
        ("Script: rename photos by date", "Rename photos by date"),
        ("NONE", ""),
        ("none.", ""),
        ("Halo! Bantuan apa yang bisa saya berikan hari ini untuk Anda semua?", ""),  # a sentence, not a title
        ("wizard sambungkan perangkat aktuator untuk pengguna awam", "Wizard sambungkan perangkat aktuator"),
        ("🚀 Peluncuran produk", "Peluncuran produk"),
        ("", ""),
    ],
)
def test_clean(raw, expected):
    assert thread_titles.clean(raw) == expected


def test_prompt_carries_both_sides_and_stays_bounded():
    prompt = thread_titles.build_prompt("tolong  cek\nlaptop " + "x" * 2000, "Saya cek CPU…")
    assert "User: tolong cek laptop" in prompt and "Assistant: Saya cek CPU…" in prompt
    assert len(prompt) < 2600
    assert "Assistant:" not in thread_titles.build_prompt("hi").split("Conversation:")[1]


async def test_endpoint_returns_a_clean_title(monkeypatch):
    from xone_agent import server
    from xone_agent.llm.base import TextDelta

    class FakeProvider:
        async def stream_chat(self, messages, tools, system=None):
            assert "Presentasi" in messages[0].content  # the few-shot prompt is sent
            yield TextDelta(text='Title: "Presentasi bahaya narkoba."')

    monkeypatch.setattr(server, "create_provider", lambda name, model=None: FakeProvider())
    res = await server.generate_title(server.TitleRequest(provider="x", user_message="buat presentasi narkoba"))
    assert res == {"title": "Presentasi bahaya narkoba"}
