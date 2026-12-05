"""Isolated LAN HTTP bridge for pairing a smartphone (HP) via QR code.

Runs on an ephemeral port on 0.0.0.0 ONLY when pairing is active, and accepts
ONLY requests carrying the per-session pairing token. The phone never gets access
to agent-core's local API (/exec, /fs/*, /chat) — it can only upload captured
images (scan, camera, qr) to the mobile inbox.

A pairing session belongs to the XMANDE user who started it: uploads land in that user's
inbox folder (mobile_inbox/u<id>) and only that user can list or delete them. If another
XMANDE user starts pairing, the old session (and its token) is closed first, so a phone
paired by one user can never upload into another user's inbox.
"""

from __future__ import annotations

import base64
import hmac
import io
import json
import secrets
import socket
import threading
import time
from dataclasses import asdict, dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import segno

from .paths import data_dir, user_scope

_MAX_UPLOAD_BYTES = 20 * 1024 * 1024


_ALLOWED_MODES = {"scan", "camera", "qr", "voice"}


@dataclass
class MobileInboxItem:
    id: str
    mode: str  # "scan" | "camera" | "qr" | "voice"
    filename: str
    path: str
    mime_type: str
    created_at: float
    data_url: str


def _inbox_dir(user_id: int | None) -> Path:
    d = data_dir() / "mobile_inbox" / user_scope(user_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def detect_lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        return ip or "127.0.0.1"
    except OSError:
        return "127.0.0.1"
    finally:
        sock.close()


def make_qr_svg_data_url(url: str) -> str:
    buf = io.BytesIO()
    segno.make(url).save(buf, kind="svg", scale=6, border=2)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{b64}"


def _mobile_page_html(token: str, default_mode: str) -> str:
    return """<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>XMANDE Connected</title>
  <style>
    body {
      margin: 0; font-family: system-ui, -apple-system, sans-serif;
      background: #121212; color: #f0f0f0; padding: 32px 20px;
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      min-height: 100vh; box-sizing: border-box; text-align: center; gap: 16px;
    }
    h1 { font-size: 20px; margin: 0; }
    p { font-size: 14px; color: #aaa; margin: 0; max-width: 340px; }
    .btn {
      display: inline-block; padding: 12px 24px; border-radius: 10px;
      background: #4a90e2; color: #fff; font-weight: 600; font-size: 14px;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <h1>Connected to XMANDE Desktop</h1>
  <p>Opening XMANDE Mobile automatically. You can close this browser tab.</p>
  <a id="openApp" class="btn" href="#">Open XMANDE Mobile</a>
  <script>
    const appUrl = "xmande://pair?url=" + encodeURIComponent(window.location.href);
    document.getElementById("openApp").href = appUrl;
    window.location.href = appUrl;
  </script>
</body>
</html>"""


class MobileBridge:
    """Manages the isolated LAN HTTP pairing server and received mobile captures."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._token: str = ""
        self._port: int = 0
        self._url: str = ""
        self._qr_svg_data_url: str = ""
        self._owner: int | None = None  # the XMANDE user this pairing session belongs to
        self._connected: bool = False
        self._device_name: str = ""
        self._pending_trigger: dict | None = None
        self._items: list[tuple[int, MobileInboxItem]] = []

    def _mark_connected(self, device_name: str = "") -> None:
        clean = device_name.strip()
        with self._lock:
            self._connected = True
            if clean:
                self._device_name = clean

    def _check_token(self, token: str) -> bool:
        with self._lock:
            return bool(self._token) and hmac.compare_digest(token, self._token)

    def _record_upload(self, mode: str, mime_type: str, raw_bytes: bytes, mlkit: bool = False) -> MobileInboxItem:
        with self._lock:
            owner = self._owner
        if owner is None:
            raise PermissionError("No active pairing session.")
        clean_mode = mode if mode in _ALLOWED_MODES else "scan"
        clean_mime = mime_type.split(";")[0].strip().lower() or (
            "audio/webm" if clean_mode == "voice" else "image/jpeg"
        )
        ext_map = {
            "image/png": "png",
            "image/jpeg": "jpg",
            "image/webp": "webp",
            "audio/webm": "webm",
            "audio/ogg": "ogg",
            "audio/mpeg": "mp3",
            "audio/mp4": "m4a",
            "audio/x-m4a": "m4a",
            "audio/aac": "aac",
            "audio/wav": "wav",
            "audio/x-wav": "wav",
        }
        ext = ext_map.get(clean_mime, "webm" if clean_mime.startswith("audio/") else "jpg")
        ts = int(time.time() * 1000)
        item_id = f"{ts}_{secrets.token_hex(4)}"
        prefix = f"mobile_{clean_mode}_mlkit" if mlkit else f"mobile_{clean_mode}"
        filename = f"{prefix}_{item_id}.{ext}"
        out_path = _inbox_dir(owner) / filename
        out_path.write_bytes(raw_bytes)

        b64 = base64.b64encode(raw_bytes).decode("ascii")
        item = MobileInboxItem(
            id=item_id,
            mode=clean_mode,
            filename=filename,
            path=str(out_path),
            mime_type=clean_mime,
            created_at=time.time(),
            data_url=f"data:{clean_mime};base64,{b64}",
        )
        with self._lock:
            self._items.append((owner, item))
            if len(self._items) > 200:
                self._items = self._items[-200:]
        return item

    def start(self, user_id: int, default_mode: str = "scan") -> dict:
        user_scope(user_id)  # a session always has an owner
        with self._lock:
            running = self._server is not None and self._thread is not None and self._thread.is_alive()
            owner = self._owner
        if running and owner != user_id:
            self.stop(owner)  # another user's session: close it (and its token) first
        with self._lock:
            if self._server is not None and self._thread is not None and self._thread.is_alive():
                return {
                    "active": True,
                    "connected": self._connected,
                    "url": self._url,
                    "port": self._port,
                    "qr_svg_data_url": self._qr_svg_data_url,
                }

            token = secrets.token_urlsafe(24)
            bridge = self

            class _Handler(BaseHTTPRequestHandler):
                def log_message(self, format: str, *args) -> None:  # noqa: A002
                    return

                def _detect_device_name(self, qs: dict[str, list[str]]) -> str:
                    explicit = (qs.get("device") or [self.headers.get("X-Device-Name") or ""])[0].strip()
                    if explicit:
                        return explicit
                    ua = self.headers.get("User-Agent") or ""
                    if "Android" in ua:
                        import re
                        m = re.search(r"Android [^;)]+;\s*([^;)]+?)(?:\s+Build/|;|\))", ua)
                        if m:
                            cand = m.group(1).strip()
                            if cand and cand.lower() not in ("k", "wv"):
                                return cand
                    if "iPhone" in ua:
                        return "iPhone"
                    if "iPad" in ua:
                        return "iPad"
                    try:
                        from .usb_bridge import list_adb_devices_sync
                        ready = [d for d in list_adb_devices_sync() if d.state == "device"]
                        if ready:
                            return (ready[0].model or ready[0].serial).replace("_", " ")
                    except Exception:
                        pass
                    return ""

                def do_GET(self) -> None:  # noqa: N802
                    parsed = urlparse(self.path)
                    qs = parse_qs(parsed.query)
                    req_token = (qs.get("token") or [""])[0]
                    if parsed.path == "/m/command" and bridge._check_token(req_token):
                        bridge._mark_connected(self._detect_device_name(qs))
                        cmd = bridge.pop_trigger()
                        body = json.dumps({"trigger": cmd}).encode("utf-8")
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    if parsed.path != "/m" or not bridge._check_token(req_token):
                        self.send_response(403)
                        self.end_headers()
                        self.wfile.write(b"Invalid or expired pairing token.")
                        return
                    bridge._mark_connected(self._detect_device_name(qs))
                    mode = (qs.get("mode") or [default_mode])[0]
                    html = _mobile_page_html(req_token, mode).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "text/html; charset=utf-8")
                    self.send_header("Content-Length", str(len(html)))
                    self.end_headers()
                    self.wfile.write(html)

                def do_POST(self) -> None:  # noqa: N802
                    parsed = urlparse(self.path)
                    qs = parse_qs(parsed.query)
                    req_token = (qs.get("token") or [""])[0]
                    if parsed.path != "/m/upload" or not bridge._check_token(req_token):
                        self.send_response(403)
                        self.end_headers()
                        self.wfile.write(b"Invalid or expired pairing token.")
                        return
                    bridge._mark_connected(self._detect_device_name(qs))
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0 or length > _MAX_UPLOAD_BYTES:
                        self.send_response(400)
                        self.end_headers()
                        self.wfile.write(b"Invalid upload size.")
                        return
                    raw = self.rfile.read(length)
                    mode = (qs.get("mode") or ["scan"])[0]
                    is_mlkit = (qs.get("mlkit") or ["0"])[0] == "1"
                    mime = self.headers.get("Content-Type") or "image/jpeg"
                    item = bridge._record_upload(mode, mime, raw, mlkit=is_mlkit)
                    resp = json.dumps({"id": item.id, "filename": item.filename, "mode": item.mode}).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(resp)))
                    self.end_headers()
                    self.wfile.write(resp)

            server = ThreadingHTTPServer(("0.0.0.0", 0), _Handler)
            port = server.server_address[1]
            lan_ip = detect_lan_ip()
            url = f"http://{lan_ip}:{port}/m?token={token}&mode={default_mode}"
            qr_svg = make_qr_svg_data_url(url)

            thread = threading.Thread(target=server.serve_forever, name="xone-mobile-bridge", daemon=True)
            thread.start()

            self._server = server
            self._thread = thread
            self._token = token
            self._owner = user_id
            self._connected = False
            self._device_name = ""
            self._port = port
            self._url = url
            self._qr_svg_data_url = qr_svg
            return {
                "active": True,
                "connected": False,
                "url": url,
                "port": port,
                "qr_svg_data_url": qr_svg,
            }

    def stop(self, user_id: int | None) -> None:
        with self._lock:
            if self._owner is not None and user_id != self._owner:
                return  # not this user's session
            self._owner = None
            self._connected = False
            self._device_name = ""
            srv = self._server
            old_port = self._port
            self._server = None
            self._thread = None
            self._token = ""
            self._port = 0
            self._url = ""
            self._qr_svg_data_url = ""
        if srv is not None:
            srv.shutdown()
            srv.server_close()
        if old_port > 0:
            def _cleanup_adb_reverse(port_to_remove: int) -> None:
                try:
                    import subprocess
                    from .usb_bridge import find_adb_executable

                    adb = find_adb_executable()
                    if adb:
                        subprocess.run(
                            [adb, "reverse", "--remove", f"tcp:{port_to_remove}"],
                            capture_output=True,
                            timeout=4,
                        )
                except Exception:
                    pass

            threading.Thread(target=_cleanup_adb_reverse, args=(old_port,), daemon=True).start()

    def shutdown(self) -> None:
        """Close any session, whoever owns it (agent-core is exiting)."""
        with self._lock:
            owner = self._owner
        self.stop(owner)

    def status(self, user_id: int | None) -> dict:
        with self._lock:
            active = (
                self._server is not None
                and self._thread is not None
                and self._thread.is_alive()
                and self._owner == user_id
            )
            return {
                "active": active,
                "connected": active and self._connected,
                "device_name": self._device_name if active else "",
                "url": self._url if active else "",
                "port": self._port if active else 0,
                "qr_svg_data_url": self._qr_svg_data_url if active else "",
            }

    def pop_trigger(self) -> dict | None:
        with self._lock:
            cmd = self._pending_trigger
            self._pending_trigger = None
            return cmd

    def request_capture(self, user_id: int | None, mode: str = "scan") -> dict:
        clean_mode = mode if mode in _ALLOWED_MODES else "scan"
        with self._lock:
            active = (
                self._server is not None
                and self._thread is not None
                and self._thread.is_alive()
                and self._owner == user_id
            )
            if not active:
                raise RuntimeError("No active phone pairing session. Connect in Actuators first.")
            self._pending_trigger = {"mode": clean_mode, "ts": time.time()}
            port = self._port
            url = self._url

        def _launch_usb_app() -> None:
            try:
                import subprocess
                from urllib.parse import urlparse
                from .usb_bridge import find_adb_executable, list_adb_devices_sync

                adb = find_adb_executable()
                if not adb:
                    return
                devices = [d for d in list_adb_devices_sync() if d.state == "device"]
                if not devices:
                    return
                serial = devices[0].serial
                parsed = urlparse(url)
                usb_url = f"http://127.0.0.1:{port}{parsed.path}?{parsed.query}"
                subprocess.run([adb, "-s", serial, "reverse", f"tcp:{port}", f"tcp:{port}"], capture_output=True, timeout=5)
                subprocess.run(
                    [
                        adb, "-s", serial, "shell", "am", "start",
                        "-n", "com.xone.mobile/.MainActivity",
                        "--es", "xone_action", clean_mode,
                        "--es", "pair_url", usb_url,
                    ],
                    capture_output=True,
                    timeout=6,
                )
            except Exception:
                pass

        threading.Thread(target=_launch_usb_app, daemon=True).start()
        return {"triggered": True, "mode": clean_mode}

    def list_inbox(self, user_id: int | None, mode: str | None = None) -> list[dict]:
        with self._lock:
            return [asdict(i) for owner, i in self._items if owner == user_id and (not mode or i.mode == mode)]

    def clear_item(self, user_id: int | None, item_id: str) -> bool:
        with self._lock:
            for idx, (owner, item) in enumerate(self._items):
                if owner == user_id and item.id == item_id:
                    self._items.pop(idx)
                    return True
            return False


bridge = MobileBridge()
