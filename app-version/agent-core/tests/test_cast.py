from __future__ import annotations

import asyncio
import json
import urllib.error
import urllib.request

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import actuator_log, cast, cast_slides
from xone_agent.tools.cast_tools import CastControlTool, CastDevicesTool, CastStatusTool, CastToTvTool

TV = cast.CastDevice(uuid="11111111-2222-3333-4444-555555555555", name="Living Room TV", model="Chromecast", host="127.0.0.1")

DECK = """# Bahaya Narkoba
- Merusak otak
- **Adiktif**
Note: Buka dengan cerita singkat.
---
## Dampak
1. Kesehatan
2. Sosial
---
## Penutup
> Katakan tidak pada narkoba
"""


class FakeLink:
    def __init__(self, device):
        self.device = device
        self.calls: list[tuple] = []
        FakeLink.last = self

    def show_page(self, url):
        self.calls.append(("page", url))

    def play_media(self, url, mime, title):
        self.calls.append(("media", url, mime, title))

    def youtube(self, video_id):
        self.calls.append(("youtube", video_id))

    def pause(self):
        self.calls.append(("pause",))

    def play(self):
        self.calls.append(("play",))

    def seek(self, s):
        self.calls.append(("seek", s))

    def set_volume(self, v):
        self.calls.append(("volume", v))

    def stop(self):
        self.calls.append(("stop",))

    def close(self):
        self.calls.append(("close",))


@pytest.fixture()
def tv(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    monkeypatch.setattr(cast, "discover", lambda: [TV])
    monkeypatch.setattr(cast, "open_link", FakeLink)
    monkeypatch.setattr(cast, "_devices", [])
    cast._sessions.clear()
    cast._by_token.clear()
    yield tmp_path
    cast._sessions.clear()
    cast._by_token.clear()
    cast._stop_server_if_idle()


def _get(url: str, headers: dict | None = None) -> tuple[int, bytes, dict]:
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=5) as res:
            return res.status, res.read(), dict(res.headers)
    except urllib.error.HTTPError as err:
        return err.code, err.read(), dict(err.headers)


def test_markdown_deck_rendering():
    slides = cast_slides.from_markdown(DECK)
    assert len(slides) == 3
    assert slides[0].html.startswith("<h1>Bahaya Narkoba</h1>") and "<strong>Adiktif</strong>" in slides[0].html
    assert slides[0].notes == "Buka dengan cerita singkat."
    assert "<ol>" in slides[1].html and "<blockquote>" in slides[2].html
    evil = cast_slides.from_markdown('# <script>alert(1)</script>\n![x" onerror="y](https://a/b.png)')[0].html
    assert "<script>" not in evil and 'onerror="y' not in evil


def test_pdf_pages_become_images(tmp_path):
    from PIL import Image

    pdf = tmp_path / "deck.pdf"
    Image.new("RGB", (800, 450), "white").save(pdf, "PDF", save_all=True, append_images=[Image.new("RGB", (800, 450), "black")])
    slides, how = cast_slides.load(pdf, tmp_path / "out")
    assert how == "pdf" and [s.image for s in slides] == ["slide001.png", "slide002.png"]
    assert (tmp_path / "out" / "slide001.png").is_file()
    with pytest.raises(cast_slides.SlideError, match="not .exe"):
        cast_slides.load(tmp_path / "x.exe", tmp_path / "out")


async def test_presenting_a_deck(tv):
    deck = tv / "narkoba.md"
    deck.write_text(DECK, encoding="utf-8")
    st = await cast.start(1, "user", path=str(deck), target_minutes=15)
    assert st["kind"] == "slides" and st["slides"] == 3 and st["slide"] == 1 and st["notes"] == "Buka dengan cerita singkat."
    kind, url = FakeLink.last.calls[0]
    assert kind == "page" and "/c/" in url
    # The TV's viewer page and its slide number, over the LAN server.
    status, body, _ = await asyncio.to_thread(_get, url)
    assert status == 200 and b"Bahaya Narkoba" in body and b"Buka dengan cerita" not in body  # notes never on the TV
    assert json.loads((await asyncio.to_thread(_get, url + "state"))[1]) == {"index": 0}
    await cast.control(1, "next", "user")
    assert json.loads((await asyncio.to_thread(_get, url + "state"))[1]) == {"index": 1}
    assert (await cast.control(1, "goto", "user", 3))["slide"] == 3
    with pytest.raises(ValueError, match="1 to 3"):
        await cast.control(1, "goto", "user", 9)
    # Wrong token: nothing.
    bad = url.replace(url.split("/c/")[1].split("/")[0], "nope")
    assert (await asyncio.to_thread(_get, bad))[0] == 404
    assert await cast.stop(1, "user") == "Stopped casting narkoba on Living Room TV."
    assert ("stop",) in FakeLink.last.calls
    with pytest.raises(urllib.error.URLError):  # nothing cast any more: the LAN server is gone
        await asyncio.to_thread(_get, url)
    assert actuator_log.read_log(1)[0]["action"] == "stop"


async def test_local_video_supports_seeking(tv):
    video = tv / "clip.mp4"
    video.write_bytes(bytes(range(256)) * 40)
    st = await cast.start(1, "user", path=str(video))
    assert st["kind"] == "video"
    kind, url, mime, title = FakeLink.last.calls[0]
    assert (kind, mime, title) == ("media", "video/mp4", "clip.mp4")
    status, body, headers = await asyncio.to_thread(_get, url, {"Range": "bytes=10-19"})
    assert status == 206 and body == bytes(range(10, 20)) and headers["Content-Range"] == "bytes 10-19/10240"
    await cast.control(1, "pause", "user")
    await cast.control(1, "seek", "user", 30)
    assert FakeLink.last.calls[-2:] == [("pause",), ("seek", 30.0)]
    with pytest.raises(ValueError, match="For videos"):
        await cast.control(1, "next", "user")
    await cast.stop(1, "user")


async def test_youtube_and_video_links(tv):
    await cast.start(1, "user", url="https://www.youtube.com/watch?v=dQw4w9WgXcQ")
    assert FakeLink.last.calls[0] == ("youtube", "dQw4w9WgXcQ")
    await cast.start(1, "user", url="https://example.com/movie.webm")  # replaces the first cast
    assert FakeLink.last.calls[0] == ("media", "https://example.com/movie.webm", "video/webm", "https://example.com/movie.webm")
    assert len(cast._sessions) == 1
    with pytest.raises(ValueError, match="one of the two"):
        await cast.start(1, "user")
    with pytest.raises(ValueError, match="http"):
        await cast.start(1, "user", url="file:///C:/secret.mp4")
    await cast.stop(1, "user")


async def test_auto_advance(tv, monkeypatch):
    monkeypatch.setattr(cast, "MIN_AUTO_S", 0.05)
    deck = tv / "d.md"
    deck.write_text(DECK, encoding="utf-8")
    await cast.start(1, "user", path=str(deck), auto_seconds=0.05)
    await asyncio.sleep(0.3)
    assert cast.current(1).index == 2  # stopped at the last slide
    await cast.stop(1, "user")


async def test_assistant_tools(tv):
    (tv / "talk.md").write_text(DECK, encoding="utf-8")
    assert CastToTvTool.requires_approval is True
    for t in (CastDevicesTool, CastControlTool, CastStatusTool):
        assert getattr(t, "requires_approval", False) is False
    assert "Living Room TV" in await CastDevicesTool(user_id=2).invoke({})
    # Documents: opened in XONE's viewer, whose Out-View the desktop casts (external screens show only Out-View).
    out = json.loads(await CastToTvTool(user_id=2, cwd=str(tv)).invoke({"path": "talk.md", "tv": "living"}))
    assert (out["ui_action"], out["app"], out["path"], out["tv"]) == ("cast_outview", "markdown", str(tv / "talk.md"), "living")
    assert json.loads(await CastToTvTool(user_id=2, cwd=str(tv)).invoke({"path": "deck.html"}) if (tv / "deck.html").write_text("<html></html>") else "{}")["app"] == "slides"
    assert "doesn't exist" in await CastToTvTool(user_id=2, cwd=str(tv)).invoke({"path": "nope.pdf"})
    assert cast.current(2) is None  # nothing cast by the tool itself for documents
    # Videos are played by the TV directly.
    (tv / "clip.mp4").write_bytes(b"0" * 100)
    assert await CastToTvTool(user_id=2, cwd=str(tv)).invoke({"path": "clip.mp4"}) == "Playing 'clip.mp4' on Living Room TV."
    assert await CastControlTool(user_id=2).invoke({"action": "pause"}) == "Paused."
    assert json.loads(await CastStatusTool(user_id=2).invoke({}))["kind"] == "video"
    assert cast.current(1) is None  # per user
    assert await CastControlTool(user_id=2).invoke({"action": "stop"}) == "Stopped casting."
    # An Out-View cast follows the app: the Assistant can't turn its pages from here.
    await cast.start(2, "user", outview_html="<html><body>x</body></html>")
    assert "turn pages in that viewer" in await CastControlTool(user_id=2).invoke({"action": "next"})
    await cast.stop(2, "user")


def test_routes(tv):
    from xone_agent.server import app

    (tv / "talk.md").write_text(DECK, encoding="utf-8")
    client = TestClient(app)
    assert client.get("/cast").status_code == 401
    assert client.get("/cast/devices", headers=login_headers(1)).json()[0]["name"] == "Living Room TV"
    assert client.get("/cast", headers=login_headers(1)).json() == {"active": False}
    st = client.post("/cast", json={"path": str(tv / "talk.md")}, headers=login_headers(1)).json()
    assert st["slides"] == 3
    assert client.post("/cast/control", json={"action": "next"}, headers=login_headers(1)).json()["slide"] == 2
    assert client.get("/cast", headers=login_headers(2)).json() == {"active": False}
    assert client.post("/cast", json={"path": str(tv / "nope.md")}, headers=login_headers(1)).status_code == 400
    assert client.get("/cast", headers=login_headers(1)).json()["slide"] == 2  # a failed request leaves the cast on
    assert "Stopped casting" in client.post("/cast/stop", headers=login_headers(1)).json()["result"]


async def test_outview_goes_to_the_tv_and_follows_the_app(tv):
    page = "<html><body><div id=v>Hal 1</div><script>window.__xoneSetPage=i=>{}</script></body></html>"
    st = await cast.start(1, "user", outview_html=page, title="Bahaya Narkoba")
    assert (st["kind"], st["title"]) == ("outview", "Bahaya Narkoba")
    _, url = FakeLink.last.calls[0]
    body = (await asyncio.to_thread(_get, url))[1].decode()
    assert body.startswith("<html><body><div id=v>Hal 1</div>")  # the Out-View itself
    assert "__xoneSetPage" in body and body.index("fetch(") < body.index("</body>")  # plus the follower
    assert json.loads((await asyncio.to_thread(_get, url + "sync"))[1]) == {"rev": 0}
    assert cast.outview_sync(1, page=3) is True
    cast.outview_sync(1, rx=0.5, ry=2)
    cast.outview_sync(1, html="<p>baru</p>")
    assert json.loads((await asyncio.to_thread(_get, url + "sync"))[1]) == {"rev": 3, "page": 3, "rx": 0.5, "ry": 1.0, "html": "<p>baru</p>"}
    assert cast.outview_sync(2, page=1) is False  # another user casts nothing
    with pytest.raises(ValueError, match="one of the two"):
        await cast.start(1, "user", outview_html="<p>x</p>", path="a.md")
    await cast.stop(1, "user")
    assert cast.outview_sync(1, page=1) is False


def test_outview_routes(tv):
    from xone_agent.server import app

    client = TestClient(app)
    assert client.post("/cast/outview/sync", json={"page": 1}).status_code == 401
    assert client.post("/cast", json={"outview_html": "<html><body>x</body></html>", "title": "Deck"}, headers=login_headers(1)).json()["kind"] == "outview"
    assert client.post("/cast/outview/sync", json={"page": 2}, headers=login_headers(1)).json() == {"casting": True}
    assert client.post("/cast/outview/sync", json={"page": 2}, headers=login_headers(2)).json() == {"casting": False}
    client.post("/cast/stop", headers=login_headers(1))
