"""Local Worker HTTP server so this PC can act as an XMANDE Worker on the LAN."""

from __future__ import annotations

import json
import os
import platform
import secrets
import shutil
import socket
import subprocess
import threading
import time
import uuid
from dataclasses import asdict, dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import urlparse

from .mobile_bridge import detect_lan_ip, make_qr_svg_data_url


def _probe_local_hardware() -> dict[str, Any]:
    cpu_cores = os.cpu_count() or 1
    ram_gb: float | None = None
    try:
        import ctypes

        class MEMORYSTATUSEX(ctypes.Structure):
            _fields_ = [
                ("dwLength", ctypes.c_ulong),
                ("dwMemoryLoad", ctypes.c_ulong),
                ("ullTotalPhys", ctypes.c_ulonglong),
                ("ullAvailPhys", ctypes.c_ulonglong),
                ("ullTotalPageFile", ctypes.c_ulonglong),
                ("ullAvailPageFile", ctypes.c_ulonglong),
                ("ullTotalVirtual", ctypes.c_ulonglong),
                ("ullAvailVirtual", ctypes.c_ulonglong),
                ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
            ]

        if os.name == "nt":
            mem = MEMORYSTATUSEX()
            mem.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem)):  # type: ignore[attr-defined]
                ram_gb = round(mem.ullTotalPhys / (1024**3), 1)
    except Exception:
        pass

    gpu = ""
    if shutil.which("nvidia-smi"):
        try:
            res = subprocess.run(
                ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if res.returncode == 0 and res.stdout.strip():
                gpu = res.stdout.strip().splitlines()[0]
        except Exception:
            pass

    return {
        "hostname": socket.gethostname(),
        "os": platform.system(),
        "arch": platform.machine(),
        "cpu_cores": cpu_cores,
        "ram_gb": ram_gb,
        "gpu": gpu,
    }


@dataclass
class _LocalJob:
    job_id: str
    command: str
    cwd: str
    status: str = "running"
    exit_code: int | None = None
    output: str = ""
    created_at: float = 0.0
    _proc: subprocess.Popen[str] | None = None


class LocalWorkerServer:
    """Singleton-style LAN worker daemon controlled from Desktop WorkstationsView."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._port: int = 0
        self._token: str = ""
        self._jobs: dict[str, _LocalJob] = {}
        self._hardware: dict[str, Any] = _probe_local_hardware()

    def status(self) -> dict[str, Any]:
        with self._lock:
            if not self._server or not self._port:
                return {"active": False, "hardware": self._hardware}
            ip = detect_lan_ip()
            name = str(self._hardware.get("hostname") or "XMANDE-Worker")
            url = f"http://{ip}:{self._port}"
            payload = json.dumps(
                {"type": "xone_worker", "name": name, "url": url, "token": self._token},
                separators=(",", ":"),
            )
            return {
                "active": True,
                "name": name,
                "url": url,
                "port": self._port,
                "token": self._token,
                "qr_payload": payload,
                "qr_svg_data_url": make_qr_svg_data_url(payload),
                "hardware": self._hardware,
                "jobs_count": len(self._jobs),
            }

    def start(self) -> dict[str, Any]:
        with self._lock:
            if self._server and self._port:
                return self.status_locked()
            self._hardware = _probe_local_hardware()
            self._token = secrets.token_urlsafe(18)
            parent = self

            class Handler(BaseHTTPRequestHandler):
                def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                    return

                def _send_json(self, code: int, body: dict[str, Any]) -> None:
                    raw = json.dumps(body).encode("utf-8")
                    self.send_response(code)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)

                def _authorized(self) -> bool:
                    auth = self.headers.get("Authorization", "")
                    if auth == f"Bearer {parent._token}":
                        return True
                    self._send_json(401, {"detail": "Unauthorized"})
                    return False

                def do_GET(self) -> None:  # noqa: N802
                    if not self._authorized():
                        return
                    parsed = urlparse(self.path)
                    path = parsed.path
                    if path == "/hardware":
                        self._send_json(200, parent._hardware)
                        return
                    if path == "/jobs":
                        with parent._lock:
                            items = [
                                {
                                    "job_id": j.job_id,
                                    "command": j.command,
                                    "status": j.status,
                                    "exit_code": j.exit_code,
                                    "created_at": j.created_at,
                                }
                                for j in reversed(list(parent._jobs.values()))
                            ]
                        self._send_json(200, {"jobs": items[:30]})
                        return
                    if path.startswith("/jobs/"):
                        job_id = path.split("/", 2)[2]
                        with parent._lock:
                            job = parent._jobs.get(job_id)
                        if not job:
                            self._send_json(404, {"detail": "Job not found"})
                            return
                        self._send_json(
                            200,
                            {
                                "job_id": job.job_id,
                                "command": job.command,
                                "status": job.status,
                                "exit_code": job.exit_code,
                                "output": job.output,
                                "created_at": job.created_at,
                            },
                        )
                        return
                    self._send_json(404, {"detail": "Not found"})

                def do_POST(self) -> None:  # noqa: N802
                    if not self._authorized():
                        return
                    parsed = urlparse(self.path)
                    path = parsed.path
                    length = int(self.headers.get("Content-Length", "0") or "0")
                    raw = self.rfile.read(length) if length > 0 else b"{}"
                    try:
                        data = json.loads(raw.decode("utf-8"))
                    except Exception:
                        data = {}

                    if path == "/jobs":
                        cmd = str(data.get("command") or "").strip()
                        if not cmd:
                            self._send_json(400, {"detail": "command is required"})
                            return
                        cwd = str(data.get("cwd") or os.path.expanduser("~"))
                        job_id = f"job-{uuid.uuid4().hex[:8]}"
                        job = _LocalJob(job_id=job_id, command=cmd, cwd=cwd, created_at=time.time())
                        with parent._lock:
                            parent._jobs[job_id] = job
                        threading.Thread(target=parent._run_job, args=(job,), daemon=True).start()
                        self._send_json(200, {"job_id": job_id, "status": "running", "command": cmd})
                        return

                    if path.startswith("/jobs/") and path.endswith("/cancel"):
                        parts = path.split("/")
                        job_id = parts[2] if len(parts) >= 4 else ""
                        with parent._lock:
                            job = parent._jobs.get(job_id)
                        if not job:
                            self._send_json(404, {"detail": "Job not found"})
                            return
                        if job._proc and job.status == "running":
                            try:
                                job._proc.terminate()
                            except Exception:
                                pass
                            job.status = "cancelled"
                        self._send_json(200, {"job_id": job_id, "status": job.status})
                        return

                    self._send_json(404, {"detail": "Not found"})

            srv = ThreadingHTTPServer(("0.0.0.0", 0), Handler)
            self._server = srv
            self._port = int(srv.server_address[1])
            self._thread = threading.Thread(target=srv.serve_forever, daemon=True)
            self._thread.start()
            return self.status_locked()

    def status_locked(self) -> dict[str, Any]:
        ip = detect_lan_ip()
        name = str(self._hardware.get("hostname") or "XMANDE-Worker")
        url = f"http://{ip}:{self._port}"
        payload = json.dumps(
            {"type": "xone_worker", "name": name, "url": url, "token": self._token},
            separators=(",", ":"),
        )
        return {
            "active": True,
            "name": name,
            "url": url,
            "port": self._port,
            "token": self._token,
            "qr_payload": payload,
            "qr_svg_data_url": make_qr_svg_data_url(payload),
            "hardware": self._hardware,
            "jobs_count": len(self._jobs),
        }

    def stop(self) -> dict[str, Any]:
        with self._lock:
            if self._server:
                try:
                    self._server.shutdown()
                    self._server.server_close()
                except Exception:
                    pass
                self._server = None
                self._port = 0
                self._token = ""
            return {"active": False, "hardware": self._hardware}

    def _run_job(self, job: _LocalJob) -> None:
        try:
            proc = subprocess.Popen(
                job.command,
                shell=True,
                cwd=job.cwd if os.path.isdir(job.cwd) else None,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
            )
            job._proc = proc
            out, _ = proc.communicate(timeout=300)
            job.output = (out or "")[-16_000:]
            job.exit_code = proc.returncode
            if job.status != "cancelled":
                job.status = "done" if proc.returncode == 0 else "error"
        except subprocess.TimeoutExpired:
            if job._proc:
                job._proc.kill()
            job.status = "error"
            job.output += "\n[Timed out after 300s]"
        except Exception as exc:
            job.status = "error"
            job.output = str(exc)


local_worker = LocalWorkerServer()
