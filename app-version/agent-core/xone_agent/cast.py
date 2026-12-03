"""Cast to TV: show a presentation or play a video on a Chromecast, a Google TV / Android TV,
or any TV with Chromecast built-in, per XMANDE user.

- Out-View (``kind="outview"``): what XMANDE's document viewers (Markdown, PDF, Slides) show in
  their Out-View window goes to the TV as is — the same page — and follows the viewer: every
  page change, scroll and edit the app sends to its Out-View window is mirrored to the TV
  (``outview_sync``). External screens only ever show the Out-View.

- Slides (cast_slides.py) are shown by a small viewer page that XMANDE serves on the local
  network and opens on the TV with DashCast; the page follows the slide number XMANDE holds,
  so ◀ ▶ in XMANDE (or the Assistant) turn the slides.
- Videos: a file on this PC is served the same way and played by the TV's media player
  (with seeking); a video URL is handed to the TV directly; YouTube links open in the TV's
  YouTube app.

The LAN server only answers paths with a random, unguessable token of an active cast, and
stops when nothing is cast. Windows may ask once whether Python may use the private network.
"""

from __future__ import annotations

import asyncio
import json
import mimetypes
import re
import secrets
import shutil
import socket
import tempfile
import threading
import time
from dataclasses import asdict, dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

from . import actuator_log, cast_slides
from .paths import user_scope

VIDEO_SUFFIXES = {".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska", ".mov": "video/mp4", ".mp3": "audio/mpeg", ".m4a": "audio/mp4"}
MIN_AUTO_S, MAX_AUTO_S = 5, 600
MAX_OUTVIEW_BYTES = 60_000_000
DISCOVERY_TTL_S = 60


class CastError(RuntimeError):
    """No such TV, it didn't answer, or the content can't be cast."""


# --- Devices (swappable for tests) ---

@dataclass
class CastDevice:
    uuid: str
    name: str
    model: str
    host: str
    port: int = 8009


BROWSER_DEVICE = CastDevice(uuid="browser", name="Browser", model="", host="")
"""Stands in for a real Chromecast on an Open in Browser session — the Out-View just serves a
plain link, so there's no device to connect to."""


def _discover() -> list[CastDevice]:
    import pychromecast

    casts, browser = pychromecast.get_chromecasts(timeout=6)
    try:
        return [CastDevice(str(c.uuid), c.name or "TV", c.model_name or "", c.cast_info.host, int(c.cast_info.port or 8009)) for c in casts]
    finally:
        browser.stop_discovery()


class CastLink:
    """A live connection to one Chromecast."""

    def __init__(self, device: CastDevice) -> None:
        import uuid

        import pychromecast
        from pychromecast.error import PyChromecastError

        # Straight to the address discovery found: connecting through mDNS needs the discovery
        # browser kept alive, and stopping it left the connection waiting forever.
        try:
            cast_uuid = uuid.UUID(device.uuid)
        except ValueError:
            cast_uuid = None
        self.cc = pychromecast.get_chromecast_from_host((device.host, device.port, cast_uuid, device.model or None, device.name))  # type: ignore[arg-type]
        try:
            self.cc.wait(timeout=15)
        except PyChromecastError as exc:
            self.cc.disconnect(timeout=2)
            raise CastError(f"{device.name} ({device.host}) didn't answer. Is it on, and on the same network as this PC?") from exc

    def show_page(self, url: str) -> None:
        from pychromecast.controllers.dashcast import DashCastController
        from pychromecast.error import PyChromecastError, UnsupportedNamespace

        dash = DashCastController()
        self.cc.register_handler(dash)
        try:
            self.cc.start_app(dash.supporting_app_id, force_launch=True, timeout=10.0)
            deadline = time.monotonic() + 4.0
            while dash.namespace not in (self.cc.socket_client.app_namespaces or ()) and time.monotonic() < deadline:
                time.sleep(0.2)
            if dash.namespace not in (self.cc.socket_client.app_namespaces or ()):
                raise UnsupportedNamespace(
                    f"Namespace {dash.namespace} is not supported by {self.cc.name} (active namespaces: {self.cc.socket_client.app_namespaces})."
                )
            dash.send_message(
                {"url": url, "force": True, "reload": False, "reload_time": 0},
                inc_session_id=True,
            )
        except UnsupportedNamespace as exc:
            raise CastError(
                f"{self.cc.name} does not support web-page DashCast ({dash.namespace}). "
                "Some Android TV / Mi Box devices only allow video/media casting and block DashCast; "
                "use Wireless Display (Miracast) or External Display (HDMI) for Out-View."
            ) from exc
        except PyChromecastError as exc:
            raise CastError(str(exc)) from exc

    def play_media(self, url: str, mime: str, title: str) -> None:
        mc = self.cc.media_controller
        mc.play_media(url, mime, title=title, stream_type="BUFFERED")
        mc.block_until_active(timeout=10)

    def youtube(self, video_id: str) -> None:
        from pychromecast.controllers.youtube import YouTubeController

        yt = YouTubeController()
        self.cc.register_handler(yt)
        yt.play_video(video_id)

    def pause(self) -> None:
        self.cc.media_controller.pause()

    def play(self) -> None:
        self.cc.media_controller.play()

    def seek(self, seconds: float) -> None:
        self.cc.media_controller.seek(max(0.0, seconds))

    def set_volume(self, level: float) -> None:
        self.cc.socket_client.receiver_controller.set_volume(max(0.0, min(1.0, level)))

    def stop(self) -> None:
        self.cc.quit_app()

    def close(self) -> None:
        self.cc.disconnect(timeout=3)


discover: Callable[[], list[CastDevice]] = _discover
open_link: Callable[[CastDevice], Any] = CastLink

_devices: list[CastDevice] = []
_devices_at = 0.0


async def devices(refresh: bool = False) -> list[CastDevice]:
    global _devices, _devices_at
    if refresh or not _devices or time.monotonic() - _devices_at > DISCOVERY_TTL_S:
        _devices = sorted(await asyncio.to_thread(discover), key=lambda d: d.name.lower())
        _devices_at = time.monotonic()
    return list(_devices)


async def find_device(ref: str | None) -> CastDevice:
    found = await devices()
    if not found:
        found = await devices(refresh=True)
    if not found:
        raise CastError("No Chromecast or TV with Chromecast built-in found on this network. Is it on, and on the same Wi-Fi as this PC?")
    if not ref:
        if len(found) == 1:
            return found[0]
        raise CastError(f"Which TV? Found: {', '.join(d.name for d in found)}.")
    want = ref.strip().lower()
    exact = [d for d in found if d.uuid == ref or d.name.lower() == want]
    partial = [d for d in found if want in d.name.lower()]
    match = exact or partial
    if len(match) != 1:
        raise CastError(f"No single TV matches '{ref}'. Found: {', '.join(d.name for d in found)}.")
    return match[0]


# --- Sessions ---

@dataclass
class Session:
    user: str
    device: CastDevice
    kind: str  # "outview" | "slides" | "video" | "url" | "youtube"
    title: str
    token: str = field(default_factory=lambda: secrets.token_urlsafe(18))
    slides: list[cast_slides.Slide] = field(default_factory=list)
    how: str = ""
    index: int = 0
    folder: Path | None = None
    media_path: Path | None = None
    media_type: str = ""
    started: float = field(default_factory=time.time)
    target_minutes: float | None = None
    auto_seconds: float | None = None
    paused: bool = False
    link: Any = None
    auto_task: asyncio.Task | None = None
    outview_html: str = ""
    outview_state: dict[str, Any] = field(default_factory=lambda: {"rev": 0})

    def public(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "device": asdict(self.device),
            "kind": self.kind,
            "title": self.title,
            "started": self.started,
            "elapsed_s": round(time.time() - self.started),
            "target_minutes": self.target_minutes,
        }
        if self.kind == "slides":
            current = self.slides[self.index]
            nxt = self.slides[self.index + 1] if self.index + 1 < len(self.slides) else None
            out.update(
                slide=self.index + 1,
                slides=len(self.slides),
                notes=current.notes,
                next_preview=_plain(nxt.html)[:160] if nxt and nxt.html else ("(image slide)" if nxt else ""),
                auto_seconds=self.auto_seconds,
                rendered_with=self.how,
            )
        else:
            out["paused"] = self.paused
        return out


def _plain(fragment: str) -> str:
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", fragment)).strip()


_sessions: dict[str, list[Session]] = {}
_by_token: dict[str, Session] = {}
_guard = threading.Lock()


def current_all(user_id: int | None) -> list[Session]:
    with _guard:
        return list(_sessions.get(user_scope(user_id), ()))


def current(user_id: int | None) -> Session | None:
    items = current_all(user_id)
    return items[-1] if items else None


# --- LAN server ---

_server: ThreadingHTTPServer | None = None
_port = 0

_VIEWER = """<!doctype html><html><head><meta charset="utf-8"><title>XMANDE</title>
<style>
html,body{margin:0;height:100%;background:#111;color:#f1f1f1;font-family:"Segoe UI",Roboto,Arial,sans-serif;overflow:hidden}
#s{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:center;padding:6vh 8vw;box-sizing:border-box;transition:opacity .25s}
#s.img{padding:0;align-items:center;background:#000}#s.img img{max-width:100%;max-height:100%}
h1{font-size:6.2vh;margin:0 0 3vh;color:#8ab4f8}h2{font-size:5vh;margin:0 0 2.5vh;color:#8ab4f8}h3{font-size:4vh;margin:0 0 2vh}
p,li,blockquote{font-size:3.6vh;line-height:1.45}li{margin:.6vh 0}blockquote{border-left:.6vh solid #8ab4f8;margin:2vh 0;padding-left:2vw;color:#ccc}
code{background:#2a2a2a;padding:.2vh .6vw;border-radius:.6vh}#s img{max-height:55vh;max-width:100%}
#n{position:fixed;right:2vw;bottom:1.5vh;font-size:2vh;color:#777}
</style></head><body><div id="s"></div><div id="n"></div>
<script>
const SLIDES=__SLIDES__;let shown=-1;
function show(i){if(i===shown)return;shown=i;const s=document.getElementById('s'),x=SLIDES[i];s.style.opacity=0;
setTimeout(()=>{if(x.image){s.className='img';s.innerHTML='<img src="img/'+encodeURIComponent(x.image)+'">'}else{s.className='';s.innerHTML=x.html}
document.getElementById('n').textContent=(i+1)+' / '+SLIDES.length;s.style.opacity=1},200)}
async function poll(){try{const r=await fetch('state',{cache:'no-store'});if(r.ok){const j=await r.json();show(j.index)}}catch(e){}setTimeout(poll,600)}
show(0);poll();
</script></body></html>"""


class _Handler(BaseHTTPRequestHandler):
    server_version = "XMANDE-Cast"

    def log_message(self, *args: Any) -> None:  # quiet
        pass

    def _send(self, code: int, body: bytes, ctype: str, extra: dict[str, str] | None = None) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", "*")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self) -> None:  # noqa: N802
        self.do_GET()

    def do_GET(self) -> None:  # noqa: N802
        parts = urlparse(self.path).path.strip("/").split("/", 2)
        with _guard:
            session = _by_token.get(parts[1]) if len(parts) >= 2 and parts[0] == "c" else None
        if session is None:
            return self._send(404, b"not found", "text/plain")
        rest = parts[2] if len(parts) > 2 else ""
        if rest == "" and session.kind == "outview":
            return self._send(200, _outview_page(session.outview_html), "text/html; charset=utf-8")
        if rest == "sync" and session.kind == "outview":
            return self._send(200, json.dumps(session.outview_state).encode(), "application/json")
        if rest == "" and session.kind == "slides":
            data = [{"html": s.html, "image": s.image} for s in session.slides]
            page = _VIEWER.replace("__SLIDES__", json.dumps(data).replace("</", "<\\/"))
            return self._send(200, page.encode("utf-8"), "text/html; charset=utf-8")
        if rest == "state":
            return self._send(200, json.dumps({"index": session.index}).encode(), "application/json")
        if rest.startswith("img/") and session.folder:
            name = rest[4:]
            img = (session.folder / name).resolve()
            if session.folder.resolve() in img.parents and img.is_file() and any(s.image == name for s in session.slides):
                return self._send(200, img.read_bytes(), "image/png")
            return self._send(404, b"not found", "text/plain")
        if rest == "media" and session.media_path:
            return self._media(session)
        return self._send(404, b"not found", "text/plain")

    def _media(self, session: Session) -> None:
        path = session.media_path
        assert path is not None
        size = path.stat().st_size
        start, end = 0, size - 1
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range", ""))
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else size - 1
            else:
                start = max(0, size - int(m.group(2)))
            end = min(end, size - 1)
            if start > end:
                return self._send(416, b"", "text/plain", {"Content-Range": f"bytes */{size}"})
        length = end - start + 1
        self.send_response(206 if m and (m.group(1) or m.group(2)) else 200)
        self.send_header("Content-Type", session.media_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if m and (m.group(1) or m.group(2)):
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        if self.command == "HEAD":
            return
        with path.open("rb") as f:
            f.seek(start)
            left = length
            try:
                while left > 0:
                    chunk = f.read(min(256 * 1024, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (ConnectionError, OSError):
                pass  # the TV closes connections while it seeks


# Follows the app like the Out-View window does: the same hooks the desktop calls there
# (__xoneSetPage / __xoneSetScroll / __xoneSetHtml), fed from XMANDE instead of Electron.
_OUTVIEW_FOLLOW = """<script>(function(){
// Plain DashCast pages report no video/media activity, so Chromecast / Google TV devices
// eventually treat the Out-View as idle and show their own screensaver over it even while this
// keeps polling underneath. The Screen Wake Lock API tells the device this page is still in use;
// re-request it if it's ever released (visibility changes, some platforms drop it periodically).
function keepAwake(){
if(!navigator.wakeLock)return;
navigator.wakeLock.request('screen').then(function(lock){
lock.addEventListener('release',function(){setTimeout(keepAwake,1000)});
}).catch(function(){setTimeout(keepAwake,5000)});
}
keepAwake();
document.addEventListener('visibilitychange',function(){if(document.visibilityState==='visible')keepAwake()});
let rev=-1,pageRev=-1;const slotRevs={};
async function tick(){try{const r=await fetch(location.pathname.replace(/\\/?$/,'/')+'sync',{cache:'no-store'});
if(r.ok){const s=await r.json();if(s.rev!==rev){rev=s.rev;
if(typeof s.page_html==='string'&&s.page_rev!==pageRev){pageRev=s.page_rev;
document.open();document.write(s.page_html);document.close();return;
}
if(typeof s.html==='string'){
if(typeof window.__xoneSetHtml==='function')window.__xoneSetHtml(s.html);
}
if(s.slots){for(const id in s.slots){const sl=s.slots[id];if(sl.rev===slotRevs[id])continue;slotRevs[id]=sl.rev;
if(typeof sl.html==='string'&&typeof window.__xoneSetSlotHtml==='function')window.__xoneSetSlotHtml(id,sl.html);
if(typeof sl.page==='number'&&typeof window.__xoneSetSlotPage==='function')window.__xoneSetSlotPage(id,sl.page);
if(typeof sl.rx==='number'&&typeof window.__xoneSetSlotScroll==='function')window.__xoneSetSlotScroll(id,sl.rx,sl.ry||0);}}
if(typeof s.page==='number'&&typeof window.__xoneSetPage==='function')window.__xoneSetPage(s.page);
if(typeof s.rx==='number'&&typeof window.__xoneSetScroll==='function')window.__xoneSetScroll(s.rx,s.ry||0);}}}catch(e){}
setTimeout(tick,400)}tick()})();</script>"""


def _outview_page(html: str) -> bytes:
    i = html.lower().rfind("</body>")
    page = html[:i] + _OUTVIEW_FOLLOW + html[i:] if i >= 0 else html + _OUTVIEW_FOLLOW
    return page.encode("utf-8")


def _ensure_server() -> int:
    global _server, _port
    with _guard:
        if _server is None:
            _server = ThreadingHTTPServer(("0.0.0.0", 0), _Handler)
            _server.daemon_threads = True
            _port = _server.server_address[1]
            threading.Thread(target=_server.serve_forever, name="xone-cast-server", daemon=True).start()
        return _port


def _stop_server_if_idle() -> None:
    global _server
    with _guard:
        if _server is not None and not _by_token:
            _server.shutdown()
            _server.server_close()
            _server = None


def lan_ip_towards(host: str) -> str:
    """This PC's address on the network the TV is on."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect((host, 8009))
            return s.getsockname()[0]
        except OSError as exc:
            raise CastError(f"This PC has no network route to the TV at {host}.") from exc


def local_lan_ip() -> str:
    """This PC's address on its own LAN, for a link with no specific device to route toward
    (Open in Browser: any device on the network can open it, not just one TV)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        try:
            s.connect(("8.8.8.8", 80))  # no packet actually sent; just picks the outbound route
            return s.getsockname()[0]
        except OSError:
            return "127.0.0.1"


def _url(session: Session, rest: str = "") -> str:
    host = lan_ip_towards(session.device.host) if session.device.host else local_lan_ip()
    return f"http://{host}:{_ensure_server()}/c/{session.token}/{rest}"


# --- Starting, controlling, stopping ---

_YOUTUBE = re.compile(r"(?:youtube\.com/(?:watch\?v=|shorts/|live/)|youtu\.be/)([A-Za-z0-9_-]{11})")


def youtube_id(url: str) -> str | None:
    m = _YOUTUBE.search(url)
    if m:
        return m.group(1)
    q = parse_qs(urlparse(url).query).get("v")
    return q[0] if q and re.fullmatch(r"[A-Za-z0-9_-]{11}", q[0]) else None


async def start(
    user_id: int,
    source: actuator_log.Source,
    *,
    device_ref: str | None = None,
    path: str | None = None,
    url: str | None = None,
    outview_html: str | None = None,
    title: str | None = None,
    auto_seconds: float | None = None,
    target_minutes: float | None = None,
    keep_existing: bool = False,
    browser: bool = False,
) -> dict[str, Any]:
    """Cast a file (path), a video link (url), or a viewer's Out-View page (outview_html).
    `browser=True` (Open in Browser) instead just serves the Out-View as a plain link anyone on
    the LAN can open — no Chromecast, Google TV or other device needed, so it sidesteps a TV's
    own screensaver/ambient-mode entirely."""
    if sum(bool(x) for x in (path, url, outview_html)) != 1:
        raise ValueError("Give a file to show, or a video link — one of the two.")
    if outview_html is not None and len(outview_html) > MAX_OUTVIEW_BYTES:
        raise ValueError("That Out-View is too big to cast.")
    if browser and not outview_html:
        raise ValueError("Open in Browser only works for the Out-View.")
    device = BROWSER_DEVICE if browser else await find_device(device_ref)
    session: Session
    if outview_html:
        session = Session(user_scope(user_id), device, "outview", (title or "Out-View").strip()[:120] or "Out-View", outview_html=outview_html)
    elif path:
        file = Path(path).expanduser()
        suffix = file.suffix.lower()
        if not file.is_file():
            raise ValueError(f"{file} doesn't exist.")
        if suffix in VIDEO_SUFFIXES:
            session = Session(user_scope(user_id), device, "video", file.name, media_path=file, media_type=VIDEO_SUFFIXES[suffix])
        else:
            folder = Path(tempfile.mkdtemp(prefix="xone-cast-"))
            try:
                slides, how = await asyncio.to_thread(cast_slides.load, file, folder)
            except cast_slides.SlideError as exc:
                shutil.rmtree(folder, ignore_errors=True)
                raise ValueError(str(exc)) from exc
            session = Session(user_scope(user_id), device, "slides", file.stem, slides=slides, how=how, folder=folder)
    else:
        assert url is not None
        if not re.match(r"^https?://", url.strip()):
            raise ValueError("A video link starts with http:// or https://.")
        vid = youtube_id(url)
        if vid:
            session = Session(user_scope(user_id), device, "youtube", f"YouTube {vid}")
        else:
            mime = mimetypes.guess_type(urlparse(url).path)[0] or "video/mp4"
            session = Session(user_scope(user_id), device, "url", url.strip(), media_type=mime)
    session.target_minutes = target_minutes
    # Replace either all existing casts for this user, or only a prior cast on the same TV.
    if keep_existing:
        for existing in current_all(user_id):
            if existing.device.uuid == device.uuid or existing.device.name == device.name:
                await _end(existing)
    else:
        await stop(user_id, source, quiet=True)
    with _guard:
        _by_token[session.token] = session
        _sessions.setdefault(session.user, []).append(session)
    if browser:
        result = session.public()
        result["url"] = _url(session)
        actuator_log.record(user_id, "cast", "start", {"device": "Browser", "title": session.title}, source, True, f'Out-View "{session.title}" open at {result["url"]}.')
        return result
    try:
        link = await asyncio.to_thread(open_link, device)
        session.link = link
        if session.kind in ("slides", "outview"):
            await asyncio.to_thread(link.show_page, _url(session))
        elif session.kind == "video":
            await asyncio.to_thread(link.play_media, _url(session, "media"), session.media_type, session.title)
        elif session.kind == "youtube":
            await asyncio.to_thread(link.youtube, youtube_id(url or "") or "")
        else:
            await asyncio.to_thread(link.play_media, url, session.media_type, session.title)
    except Exception as exc:  # noqa: BLE001
        await _end(session)
        text = f"Couldn't cast to {device.name}: {exc}"
        actuator_log.record(user_id, "cast", "start", {"device": device.name, "title": session.title}, source, False, text)
        raise CastError(text) from exc
    if auto_seconds and session.kind == "slides":
        set_auto(user_id, auto_seconds)
    what = f"{len(session.slides)} slides" if session.kind == "slides" else session.kind
    actuator_log.record(user_id, "cast", "start", {"device": device.name, "title": session.title, "kind": session.kind}, source, True, f"Casting {session.title} ({what}) to {device.name}.")
    return session.public()


def outview_sync(
    user_id: int | None,
    page: int | None = None,
    rx: float | None = None,
    ry: float | None = None,
    html: str | None = None,
    slot_id: str | None = None,
    page_html: str | None = None,
) -> bool:
    """Mirror what the app sends its Out-View window (page, scroll, new HTML) to all active TVs.
    With `slot_id` (Multi-Tab Out-View), only that tab's pane is patched in place instead of
    resending the whole composite page. `page_html` is a different thing: the Out-View's overall
    structure changed (a tab was added/removed, or the Split/Grid layout changed) — kept separate
    from `html`/`slot_id` so an Open in Browser tab, with no way to be told to reload a new link,
    can tell "the page itself must be rebuilt" apart from an ordinary keystroke's content patch,
    which would otherwise flicker-reload on every one once any rebuild had ever happened.
    False when no Out-View is being cast."""
    sessions = [s for s in current_all(user_id) if s.kind == "outview"]
    if not sessions:
        return False
    if html is not None and len(html) > MAX_OUTVIEW_BYTES:
        raise ValueError("That Out-View is too big to cast.")
    if page_html is not None and len(page_html) > MAX_OUTVIEW_BYTES:
        raise ValueError("That Out-View is too big to cast.")
    for session in sessions:
        state = dict(session.outview_state)
        if slot_id:
            slots = dict(state.get("slots", {}))
            slot = dict(slots.get(slot_id, {}))
            if page is not None:
                slot["page"] = max(0, int(page))
            if rx is not None or ry is not None:
                slot["rx"] = max(0.0, min(1.0, float(rx or 0)))
                slot["ry"] = max(0.0, min(1.0, float(ry or 0)))
            if html is not None:
                slot["html"] = html
            slot["rev"] = int(slot.get("rev", 0)) + 1
            slots[slot_id] = slot
            state["slots"] = slots
        else:
            if page is not None:
                state["page"] = max(0, int(page))
            if rx is not None or ry is not None:
                state["rx"] = max(0.0, min(1.0, float(rx or 0)))
                state["ry"] = max(0.0, min(1.0, float(ry or 0)))
            if html is not None:
                state["html"] = html
                session.outview_html = html
        if page_html is not None:
            state["page_html"] = page_html
            state["page_rev"] = int(state.get("page_rev", 0)) + 1
            session.outview_html = page_html
        state["rev"] = int(state.get("rev", 0)) + 1
        session.outview_state = state
    return True


def set_auto(user_id: int | None, seconds: float | None) -> None:
    """Turn the slides by themselves every N seconds (None/0: off)."""
    session = current(user_id)
    if session is None or session.kind != "slides":
        raise ValueError("Nothing is being presented.")
    if session.auto_task:
        session.auto_task.cancel()
        session.auto_task = None
    session.auto_seconds = None
    if seconds:
        session.auto_seconds = max(MIN_AUTO_S, min(MAX_AUTO_S, float(seconds)))

        async def _tick() -> None:
            while session.index < len(session.slides) - 1:
                await asyncio.sleep(session.auto_seconds or MAX_AUTO_S)
                session.index += 1
            session.auto_seconds = None

        session.auto_task = asyncio.create_task(_tick())


async def control(user_id: int, action: str, source: actuator_log.Source, value: float | None = None) -> dict[str, Any]:
    session = current(user_id)
    if session is None:
        raise ValueError("Nothing is being cast right now.")
    action = action.strip().lower()
    if action == "stop":
        await stop(user_id, source)
        return {"stopped": True}
    if session.kind == "outview":
        if action == "volume":
            await asyncio.to_thread(session.link.set_volume, float(value or 0))
            return session.public()
        raise ValueError("The TV shows the Out-View of XMANDE's viewer and follows it: turn pages in that viewer. Here: volume or stop.")
    if session.kind == "slides":
        last = len(session.slides) - 1
        if action == "next":
            session.index = min(last, session.index + 1)
        elif action in ("previous", "prev", "back"):
            session.index = max(0, session.index - 1)
        elif action == "goto":
            if value is None or not 1 <= int(value) <= last + 1:
                raise ValueError(f"Slides go from 1 to {last + 1}.")
            session.index = int(value) - 1
        elif action == "auto":
            set_auto(user_id, value)
        elif action == "volume":
            await asyncio.to_thread(session.link.set_volume, float(value or 0))
        else:
            raise ValueError("For slides: next, previous, goto, auto, volume or stop.")
    else:
        if action == "pause":
            await asyncio.to_thread(session.link.pause)
            session.paused = True
        elif action in ("play", "resume"):
            await asyncio.to_thread(session.link.play)
            session.paused = False
        elif action == "seek":
            await asyncio.to_thread(session.link.seek, float(value or 0))
        elif action == "volume":
            await asyncio.to_thread(session.link.set_volume, float(value or 0))
        else:
            raise ValueError("For videos: pause, play, seek, volume or stop.")
    return session.public()


async def _end(session: Session) -> None:
    if session.auto_task:
        session.auto_task.cancel()
    with _guard:
        _by_token.pop(session.token, None)
        user_list = _sessions.get(session.user)
        if user_list:
            _sessions[session.user] = [s for s in user_list if s is not session]
            if not _sessions[session.user]:
                _sessions.pop(session.user, None)
    if session.link is not None:
        try:
            await asyncio.to_thread(session.link.stop)
        except Exception:  # noqa: BLE001 - the TV may already be off
            pass
        try:
            await asyncio.to_thread(session.link.close)
        except Exception:  # noqa: BLE001
            pass
    if session.folder:
        shutil.rmtree(session.folder, ignore_errors=True)
    _stop_server_if_idle()


async def stop(user_id: int, source: actuator_log.Source, quiet: bool = False, device: str | None = None) -> str:
    sessions = current_all(user_id)
    if not sessions:
        return "Nothing was being cast."
    if device:
        needle = device.strip().lower()
        targets = [s for s in sessions if s.device.uuid.lower() == needle or s.device.name.lower() == needle]
        if not targets:
            return f"Nothing was being cast on {device}."
    else:
        targets = sessions
    for s in targets:
        await _end(s)
    names = ", ".join(s.device.name for s in targets)
    text = f"Stopped casting on {names}." if len(targets) > 1 else f"Stopped casting {targets[0].title} on {names}."
    if not quiet:
        actuator_log.record(user_id, "cast", "stop", {"device": names}, source, True, text)
    return text
