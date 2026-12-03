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
    safe_token = json.dumps(token)
    safe_mode = json.dumps(default_mode if default_mode in _ALLOWED_MODES else "scan")
    return f"""<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1" />
  <title>XMANDE Mobile Actuator</title>
  <style>
    body {{
      margin: 0; font-family: system-ui, -apple-system, sans-serif;
      background: #121212; color: #f0f0f0; padding: 20px;
      display: flex; flex-direction: column; gap: 16px; max-width: 480px; margin-inline: auto;
    }}
    h1 {{ font-size: 20px; margin: 0; }}
    p {{ font-size: 13px; color: #aaa; margin: 0; }}
    .modes {{ display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; }}
    .mode-btn {{
      padding: 12px 8px; border-radius: 10px; border: 1px solid #333;
      background: #1e1e1e; color: #ddd; font-weight: 600; font-size: 13px; cursor: pointer;
    }}
    .mode-btn.active {{ border-color: #4a90e2; background: #1c2c40; color: #fff; }}
    .capture-box {{
      display: flex; flex-direction: column; align-items: center; gap: 12px;
      padding: 24px 16px; border-radius: 14px; border: 2px dashed #3a3a3a; background: #181818;
      text-align: center;
    }}
    .capture-label {{
      display: inline-block; padding: 14px 24px; border-radius: 10px;
      background: #4a90e2; color: #fff; font-weight: 700; font-size: 15px; cursor: pointer;
    }}
    input[type="file"] {{ display: none; }}
    #status {{ font-size: 13px; color: #8fd18f; min-height: 20px; }}
    #preview {{ max-width: 100%; border-radius: 10px; display: none; border: 1px solid #333; }}
  </style>
</head>
<body>
  <h1>XMANDE Mobile Companion</h1>
  <p>Gunakan kamera atau mikrofon HP ini untuk mengirim hasil scan dokumen, foto, QR Code, atau rekaman suara langsung ke XMANDE di PC.</p>

  <div class="modes">
    <button class="mode-btn" data-mode="scan" onclick="setMode('scan')">Scan Dokumen</button>
    <button class="mode-btn" data-mode="camera" onclick="setMode('camera')">Kamera</button>
    <button class="mode-btn" data-mode="qr" onclick="setMode('qr')">QR Code</button>
    <button class="mode-btn" data-mode="voice" onclick="setMode('voice')">Rekam Suara</button>
  </div>

  <div class="capture-box">
    <label class="capture-label" for="fileInput" id="captureLabel">Buka Kamera HP</label>
    <input id="fileInput" type="file" accept="image/*" capture="environment" />
    <div id="status">Siap menerima tangkapan dari HP.</div>
    <img id="preview" alt="Preview" />
    <audio id="audioPreview" controls style="width: 100%; display: none;"></audio>
  </div>

  <script>
    const TOKEN = {safe_token};
    let currentMode = {safe_mode};
    const labels = {{
      scan: "Scan Dokumen dengan Kamera",
      camera: "Ambil Foto Kamera",
      qr: "Foto / Scan QR Code",
      voice: "Rekam / Pilih Audio HP"
    }};
    function setMode(m) {{
      currentMode = m;
      document.querySelectorAll(".mode-btn").forEach(b => {{
        b.classList.toggle("active", b.dataset.mode === m);
      }});
      const inputEl = document.getElementById("fileInput");
      if (m === "voice") {{
        inputEl.setAttribute("accept", "audio/*");
        inputEl.setAttribute("capture", "microphone");
      }} else {{
        inputEl.setAttribute("accept", "image/*");
        inputEl.setAttribute("capture", "environment");
      }}
      document.getElementById("captureLabel").textContent = labels[m] || "Buka Kamera HP";
    }}
    setMode(currentMode);

    document.getElementById("fileInput").addEventListener("change", async (e) => {{
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const statusEl = document.getElementById("status");
      const previewEl = document.getElementById("preview");
      const audioEl = document.getElementById("audioPreview");
      statusEl.style.color = "#aaa";
      statusEl.textContent = "Mengirim ke XMANDE PC...";
      const objUrl = URL.createObjectURL(file);
      if (currentMode === "voice" || (file.type && file.type.startsWith("audio/"))) {{
        previewEl.style.display = "none";
        audioEl.src = objUrl;
        audioEl.style.display = "block";
      }} else {{
        audioEl.style.display = "none";
        previewEl.src = objUrl;
        previewEl.style.display = "block";
      }}
      try {{
        const fallbackType = currentMode === "voice" ? "audio/webm" : "image/jpeg";
        const res = await fetch(`/m/upload?token=${{encodeURIComponent(TOKEN)}}&mode=${{encodeURIComponent(currentMode)}}`, {{
          method: "POST",
          headers: {{ "Content-Type": file.type || fallbackType }},
          body: file,
        }});
        if (!res.ok) throw new Error(await res.text());
        statusEl.style.color = "#8fd18f";
        statusEl.textContent = "Terkirim ke XMANDE! Anda bisa mengambil lagi atau kembali ke PC.";
      }} catch (err) {{
        statusEl.style.color = "#f28b82";
        statusEl.textContent = "Gagal mengirim: " + err.message;
      }} finally {{
        e.target.value = "";
      }}
    }});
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
        self._items: list[tuple[int, MobileInboxItem]] = []

    def _mark_connected(self) -> None:
        with self._lock:
            self._connected = True

    def _check_token(self, token: str) -> bool:
        with self._lock:
            return bool(self._token) and hmac.compare_digest(token, self._token)

    def _record_upload(self, mode: str, mime_type: str, raw_bytes: bytes) -> MobileInboxItem:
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
        filename = f"mobile_{clean_mode}_{item_id}.{ext}"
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

                def do_GET(self) -> None:  # noqa: N802
                    parsed = urlparse(self.path)
                    qs = parse_qs(parsed.query)
                    req_token = (qs.get("token") or [""])[0]
                    if parsed.path != "/m" or not bridge._check_token(req_token):
                        self.send_response(403)
                        self.end_headers()
                        self.wfile.write(b"Invalid or expired pairing token.")
                        return
                    bridge._mark_connected()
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
                    length = int(self.headers.get("Content-Length") or "0")
                    if length <= 0 or length > _MAX_UPLOAD_BYTES:
                        self.send_response(400)
                        self.end_headers()
                        self.wfile.write(b"Invalid upload size.")
                        return
                    raw = self.rfile.read(length)
                    mode = (qs.get("mode") or ["scan"])[0]
                    mime = self.headers.get("Content-Type") or "image/jpeg"
                    item = bridge._record_upload(mode, mime, raw)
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
            srv = self._server
            self._server = None
            self._thread = None
            self._token = ""
            self._port = 0
            self._url = ""
            self._qr_svg_data_url = ""
        if srv is not None:
            srv.shutdown()
            srv.server_close()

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
                "url": self._url if active else "",
                "port": self._port if active else 0,
                "qr_svg_data_url": self._qr_svg_data_url if active else "",
            }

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
