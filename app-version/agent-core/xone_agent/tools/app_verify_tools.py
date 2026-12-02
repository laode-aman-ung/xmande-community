"""App Launch & Verification tools for both non-GUI (CLI/API/Server) and GUI applications."""

from __future__ import annotations

import asyncio
import collections
import ctypes
import json
import os
import socket
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from .. import ocr
from ..paths import data_dir
from .base import Tool

_MAX_LOG_LINES = 400
_LOCK = threading.Lock()


@dataclass
class ManagedApp:
    app_id: str
    command: str
    cwd: str | None
    process: subprocess.Popen[str]
    started_at: float
    lines: collections.deque[str] = field(default_factory=lambda: collections.deque(maxlen=_MAX_LOG_LINES))


_APPS: dict[str, ManagedApp] = {}


def _reader_thread(app: ManagedApp, stream: Any, prefix: str) -> None:
    try:
        for raw_line in iter(stream.readline, ""):
            line = raw_line.rstrip("\r\n")
            if line:
                app.lines.append(f"[{prefix}] {line}")
    except Exception:  # noqa: BLE001
        pass
    finally:
        try:
            stream.close()
        except Exception:  # noqa: BLE001
            pass


def _is_port_open(port: int, host: str = "127.0.0.1") -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.4):
            return True
    except OSError:
        return False


def _stop_process_tree(proc: subprocess.Popen[str]) -> None:
    if proc.poll() is not None:
        return
    if sys.platform == "win32":
        subprocess.run(
            ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            check=False,
        )
    else:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()


def stop_all_managed_apps() -> None:
    with _LOCK:
        apps = list(_APPS.values())
        _APPS.clear()
    for app in apps:
        _stop_process_tree(app.process)


def _list_windows_windows(pid: int | None = None, title_filter: str | None = None) -> list[dict[str, Any]]:
    if sys.platform != "win32":
        return []
    user32 = ctypes.windll.user32

    class RECT(ctypes.Structure):
        _fields_ = [("left", ctypes.c_long), ("top", ctypes.c_long), ("right", ctypes.c_long), ("bottom", ctypes.c_long)]

    results: list[dict[str, Any]] = []
    needle = title_filter.lower().strip() if title_filter else None

    @ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
    def _enum_cb(hwnd: int, _lparam: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return True
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        title = buf.value.strip()
        if not title:
            return True

        win_pid = ctypes.c_ulong()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(win_pid))
        if pid is not None and win_pid.value != pid:
            return True
        if needle and needle not in title.lower():
            return True

        rect = RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rect))
        width = rect.right - rect.left
        height = rect.bottom - rect.top
        if width <= 0 or height <= 0:
            return True

        results.append(
            {
                "hwnd": int(hwnd),
                "pid": int(win_pid.value),
                "title": title,
                "bounds": {"left": rect.left, "top": rect.top, "width": width, "height": height},
            }
        )
        return True

    user32.EnumWindows(_enum_cb, 0)
    return results


def _capture_bbox(bounds: dict[str, int], dest: Path) -> bool:
    dest.parent.mkdir(parents=True, exist_ok=True)
    left, top, width, height = bounds["left"], bounds["top"], bounds["width"], bounds["height"]
    try:
        from PIL import ImageGrab

        img = ImageGrab.grab(bbox=(left, top, left + width, top + height))
        img.save(str(dest))
        return True
    except Exception:  # noqa: BLE001
        pass

    if sys.platform == "win32":
        ps_script = (
            "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; "
            f"$bmp = New-Object System.Drawing.Bitmap({width}, {height}); "
            "$g = [System.Drawing.Graphics]::FromImage($bmp); "
            f"$g.CopyFromScreen({left}, {top}, 0, 0, $bmp.Size); "
            f"$bmp.Save('{str(dest).replace(chr(39), chr(39)*2)}'); "
            "$g.Dispose(); $bmp.Dispose()"
        )
        res = subprocess.run(
            ["powershell", "-NoProfile", "-Command", ps_script],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=10,
            check=False,
        )
        return res.returncode == 0 and dest.is_file()
    return False


class LaunchAppTool(Tool):
    name = "launch_app"
    description = (
        "Launch a built application (dev server, API, CLI, or GUI desktop app) in the background, "
        "wait briefly to detect immediate startup crashes, optionally check a TCP port, and return "
        "app_id + initial logs for verification."
    )
    parameters = {
        "type": "object",
        "properties": {
            "command": {"type": "string", "description": "Command to launch the app."},
            "cwd": {"type": "string", "description": "Optional working directory (defaults to active workspace)."},
            "wait_seconds": {"type": "number", "description": "Seconds to wait for startup/crash check (default 2.0)."},
            "port": {"type": "integer", "description": "Optional TCP port to check whether the app is listening."},
        },
        "required": ["command"],
    }

    def __init__(self, cwd: str | None = None) -> None:
        self._cwd = cwd

    async def run(self, arguments: dict[str, Any]) -> str:
        cmd = str(arguments.get("command") or "").strip()
        if not cmd:
            return "Error: missing required argument 'command'."
        work_dir = str(arguments.get("cwd") or self._cwd or "") or None
        wait_s = max(0.2, min(15.0, float(arguments.get("wait_seconds") or 2.0)))
        port = arguments.get("port")

        proc = subprocess.Popen(
            cmd,
            shell=True,
            cwd=work_dir,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        app_id = f"app-{uuid.uuid4().hex[:8]}"
        managed = ManagedApp(app_id=app_id, command=cmd, cwd=work_dir, process=proc, started_at=time.time())
        with _LOCK:
            _APPS[app_id] = managed

        if proc.stdout is not None:
            threading.Thread(target=_reader_thread, args=(managed, proc.stdout, "out"), daemon=True).start()
        if proc.stderr is not None:
            threading.Thread(target=_reader_thread, args=(managed, proc.stderr, "err"), daemon=True).start()

        deadline = time.time() + wait_s
        listening = False
        while time.time() < deadline:
            if proc.poll() is not None:
                break
            if port is not None and _is_port_open(int(port)):
                listening = True
                break
            await asyncio.sleep(0.2)

        exit_code = proc.poll()
        status = "exited" if exit_code is not None else "running"
        payload: dict[str, Any] = {
            "app_id": app_id,
            "pid": proc.pid,
            "status": status,
            "exit_code": exit_code,
            "logs": list(managed.lines)[-40:],
        }
        if port is not None:
            payload["port"] = int(port)
            payload["listening"] = listening or _is_port_open(int(port))
        return json.dumps(payload, indent=2)


class AppLogsTool(Tool):
    name = "app_logs"
    description = "Check status (running/exited) and recent stdout/stderr logs of a launched app."
    parameters = {
        "type": "object",
        "properties": {
            "app_id": {"type": "string", "description": "The app_id returned by launch_app."},
            "tail_lines": {"type": "integer", "description": "Number of recent log lines (default 80)."},
        },
        "required": ["app_id"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        app_id = str(arguments.get("app_id") or "").strip()
        tail = max(1, min(400, int(arguments.get("tail_lines") or 80)))
        with _LOCK:
            app = _APPS.get(app_id)
        if app is None:
            return f"Error: unknown app_id '{app_id}'."
        exit_code = app.process.poll()
        return json.dumps(
            {
                "app_id": app_id,
                "pid": app.process.pid,
                "status": "exited" if exit_code is not None else "running",
                "exit_code": exit_code,
                "logs": list(app.lines)[-tail:],
            },
            indent=2,
        )


class VerifyHttpEndpointTool(Tool):
    name = "verify_http_endpoint"
    description = (
        "Send an HTTP request to a launched web app or API endpoint to verify status code, "
        "response time, and expected body content."
    )
    parameters = {
        "type": "object",
        "properties": {
            "url": {"type": "string", "description": "Target URL, e.g. http://127.0.0.1:8000/health"},
            "method": {"type": "string", "description": "HTTP method (default GET)."},
            "expected_status": {"type": "integer", "description": "Expected HTTP status code (default 200)."},
            "contains": {"type": "string", "description": "Optional substring that must appear in the response body."},
            "timeout_s": {"type": "number", "description": "Timeout in seconds (default 8)."},
        },
        "required": ["url"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        url = str(arguments.get("url") or "").strip()
        if not url:
            return "Error: missing required argument 'url'."
        method = str(arguments.get("method") or "GET").upper()
        expected_status = int(arguments.get("expected_status") or 200)
        contains = arguments.get("contains")
        timeout_s = float(arguments.get("timeout_s") or 8.0)

        t0 = time.perf_counter()
        try:
            async with httpx.AsyncClient(timeout=timeout_s, follow_redirects=True) as client:
                resp = await client.request(method, url)
        except Exception as exc:  # noqa: BLE001
            return json.dumps({"ok": False, "url": url, "error": str(exc)}, indent=2)

        elapsed_ms = round((time.perf_counter() - t0) * 1000, 1)
        body = resp.text
        status_ok = resp.status_code == expected_status
        contains_ok = True if not contains else (str(contains) in body)
        return json.dumps(
            {
                "ok": status_ok and contains_ok,
                "url": url,
                "status_code": resp.status_code,
                "expected_status": expected_status,
                "contains_matched": contains_ok,
                "elapsed_ms": elapsed_ms,
                "content_type": resp.headers.get("content-type", ""),
                "body_snippet": body[:1500],
            },
            indent=2,
        )


class InspectGuiWindowTool(Tool):
    name = "inspect_gui_window"
    description = (
        "Inspect a running GUI application's visible window(s) by app_id or window title, "
        "capture a screenshot, and extract rendered UI text via offline OCR to verify layout/labels/errors."
    )
    parameters = {
        "type": "object",
        "properties": {
            "app_id": {"type": "string", "description": "Optional app_id from launch_app."},
            "window_title": {"type": "string", "description": "Optional partial window title to match."},
            "capture_screenshot": {"type": "boolean", "description": "Capture screenshot + run OCR (default true)."},
        },
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        app_id = str(arguments.get("app_id") or "").strip() or None
        title_filter = str(arguments.get("window_title") or "").strip() or None
        do_capture = bool(arguments.get("capture_screenshot", True))

        pid: int | None = None
        if app_id:
            with _LOCK:
                app = _APPS.get(app_id)
            if app is None:
                return f"Error: unknown app_id '{app_id}'."
            pid = app.process.pid

        windows = await asyncio.to_thread(_list_windows_windows, pid, title_filter)
        result: dict[str, Any] = {"windows": windows[:10]}

        if do_capture and windows:
            target = windows[0]
            cap_path = data_dir() / "captures" / f"gui_{uuid.uuid4().hex[:8]}.png"
            captured = await asyncio.to_thread(_capture_bbox, target["bounds"], cap_path)
            result["screenshot_path"] = str(cap_path) if captured else None
            if captured:
                try:
                    ocr_text = await asyncio.to_thread(ocr.image_to_text, cap_path)
                    result["ocr_text"] = ocr_text[:4000]
                except Exception as exc:  # noqa: BLE001
                    result["ocr_error"] = str(exc)

        return json.dumps(result, indent=2)


class StopAppTool(Tool):
    name = "stop_app"
    description = "Stop a background application previously started with launch_app."
    parameters = {
        "type": "object",
        "properties": {"app_id": {"type": "string", "description": "The app_id to terminate."}},
        "required": ["app_id"],
    }

    async def run(self, arguments: dict[str, Any]) -> str:
        app_id = str(arguments.get("app_id") or "").strip()
        with _LOCK:
            app = _APPS.pop(app_id, None)
        if app is None:
            return f"Error: unknown app_id '{app_id}'."
        await asyncio.to_thread(_stop_process_tree, app.process)
        return json.dumps({"stopped": True, "app_id": app_id, "pid": app.process.pid})
