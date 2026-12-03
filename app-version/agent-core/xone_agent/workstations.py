"""Workstation actuator: manage SSH targets (Linux/Windows) and run remote jobs or transfers.

Each XMANDE user has their own list (`workstations_u<id>.json`): an SSH target is a door into
another machine, so one XMANDE user must never see or use another's. The earlier shared
list moves to the first user who opens it.
"""

from __future__ import annotations

import asyncio
import json
import shlex
import subprocess
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

import httpx

from .config import clear_api_key, get_api_key, set_api_key
from .paths import data_dir, user_scope

OsType = Literal["auto", "linux", "windows"]


@dataclass
class Workstation:
    id: str
    name: str
    host: str
    username: str
    port: int = 22
    os_type: OsType = "auto"
    identity_file: str = ""
    capabilities: str = ""
    default_workdir: str = ""
    worker_url: str = ""


def _store_path(user_id: int | None) -> Path:
    return data_dir() / f"workstations_{user_scope(user_id)}.json"


def _adopt_legacy(user_id: int | None) -> None:
    legacy = data_dir() / "workstations.json"
    target = _store_path(user_id)
    if legacy.is_file() and not target.is_file():
        legacy.replace(target)


def load_workstations(user_id: int | None) -> list[Workstation]:
    _adopt_legacy(user_id)
    path = _store_path(user_id)
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return []
        return [Workstation(**item) for item in raw if isinstance(item, dict) and item.get("id")]
    except (OSError, json.JSONDecodeError, TypeError):
        return []


def _save_workstations(user_id: int | None, items: list[Workstation]) -> None:
    _store_path(user_id).write_text(json.dumps([asdict(w) for w in items], indent=2), encoding="utf-8")


def upsert_workstation(
    user_id: int | None,
    *,
    name: str,
    host: str,
    username: str,
    port: int = 22,
    os_type: OsType = "auto",
    identity_file: str = "",
    capabilities: str = "",
    default_workdir: str = "",
    worker_url: str = "",
    worker_token: str | None = None,
    ws_id: str | None = None,
) -> Workstation:
    items = load_workstations(user_id)
    target_id = ws_id or f"ws-{uuid.uuid4().hex[:8]}"
    ws = Workstation(
        id=target_id,
        name=name.strip(),
        host=host.strip(),
        username=username.strip(),
        port=int(port) if port else 22,
        os_type=os_type,
        identity_file=identity_file.strip(),
        capabilities=capabilities.strip(),
        default_workdir=default_workdir.strip(),
        worker_url=worker_url.strip().rstrip("/"),
    )
    if worker_token is not None and worker_token.strip():
        set_api_key(f"ws_worker_{target_id}", worker_token.strip())
    for idx, existing in enumerate(items):
        if existing.id == target_id:
            items[idx] = ws
            _save_workstations(user_id, items)
            return ws
    items.append(ws)
    _save_workstations(user_id, items)
    return ws


def delete_workstation(user_id: int | None, ws_id: str) -> bool:
    items = load_workstations(user_id)
    filtered = [w for w in items if w.id != ws_id]
    if len(filtered) == len(items):
        return False
    clear_api_key(f"ws_worker_{ws_id}")
    _save_workstations(user_id, filtered)
    return True


def get_worker_token(ws_id: str) -> str | None:
    return get_api_key(f"ws_worker_{ws_id}")


def get_workstation(user_id: int | None, ws_id: str) -> Workstation | None:
    for w in load_workstations(user_id):
        if w.id == ws_id:
            return w
    return None


def _base_ssh_args(ws: Workstation, for_scp: bool = False) -> list[str]:
    args = [
        "scp" if for_scp else "ssh",
        "-o",
        "BatchMode=yes",
        "-o",
        "ConnectTimeout=8",
        "-o",
        "StrictHostKeyChecking=accept-new",
    ]
    if ws.port and ws.port != 22:
        args.extend(["-P" if for_scp else "-p", str(ws.port)])
    if ws.identity_file:
        args.extend(["-i", ws.identity_file])
    return args


def _remote_target(ws: Workstation) -> str:
    return f"{ws.username}@{ws.host}" if ws.username else ws.host


def _wrap_cwd(command: str, cwd: str | None, os_type: OsType) -> str:
    if not cwd:
        return command
    if os_type == "windows":
        escaped = cwd.replace('"', '""')
        return f'cd /d "{escaped}" && {command}'
    return f"cd {shlex.quote(cwd)} && {command}"


def run_ssh_command_sync(
    ws: Workstation,
    command: str,
    cwd: str | None = None,
    timeout_s: int = 120,
) -> dict:
    effective_cwd = cwd or ws.default_workdir or None
    full_cmd = _wrap_cwd(command, effective_cwd, ws.os_type)
    argv = [*_base_ssh_args(ws, for_scp=False), _remote_target(ws), full_cmd]
    started = time.monotonic()
    try:
        proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout_s)
        return {
            "exit_code": proc.returncode,
            "stdout": proc.stdout,
            "stderr": proc.stderr,
            "timed_out": False,
            "duration_s": round(time.monotonic() - started, 2),
        }
    except subprocess.TimeoutExpired as exc:
        return {
            "exit_code": None,
            "stdout": exc.stdout.decode(errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or ""),
            "stderr": exc.stderr.decode(errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or ""),
            "timed_out": True,
            "duration_s": round(time.monotonic() - started, 2),
        }


async def run_ssh_command(
    ws: Workstation,
    command: str,
    cwd: str | None = None,
    timeout_s: int = 120,
) -> dict:
    return await asyncio.to_thread(run_ssh_command_sync, ws, command, cwd, timeout_s)


def probe_workstation_sync(ws: Workstation) -> dict:
    """Check SSH reachability and gather OS, CPU/RAM, and GPU (nvidia-smi) info."""
    if ws.os_type == "windows":
        probe_cmd = (
            'powershell -NoProfile -Command "'
            "$os=(Get-CimInstance Win32_OperatingSystem); "
            "Write-Output ('OS: ' + $os.Caption); "
            "Write-Output ('RAM Free/Total MB: ' + [math]::Round($os.FreePhysicalMemory/1024) + '/' + [math]::Round($os.TotalVisibleMemorySize/1024)); "
            "if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader }"
            '"'
        )
    else:
        probe_cmd = (
            "uname -srm; "
            "(command -v free >/dev/null && free -h | sed -n '1,2p') || true; "
            "(command -v nvidia-smi >/dev/null && nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader) || true"
        )
    res = run_ssh_command_sync(ws, probe_cmd, cwd=None, timeout_s=15)
    return {
        "reachable": res["exit_code"] == 0,
        "exit_code": res["exit_code"],
        "summary": res["stdout"].strip() or res["stderr"].strip(),
        "duration_s": res["duration_s"],
    }


async def probe_workstation(ws: Workstation) -> dict:
    return await asyncio.to_thread(probe_workstation_sync, ws)


def transfer_file_sync(
    ws: Workstation,
    direction: Literal["upload", "download"],
    local_path: str,
    remote_path: str,
    timeout_s: int = 300,
) -> dict:
    remote_spec = f"{_remote_target(ws)}:{remote_path}"
    base = [*_base_ssh_args(ws, for_scp=True), "-r"]
    if direction == "upload":
        argv = [*base, local_path, remote_spec]
    else:
        argv = [*base, remote_spec, local_path]

    started = time.monotonic()
    proc = subprocess.run(argv, capture_output=True, text=True, timeout=timeout_s)
    return {
        "exit_code": proc.returncode,
        "stdout": proc.stdout,
        "stderr": proc.stderr,
        "duration_s": round(time.monotonic() - started, 2),
    }


async def transfer_file(
    ws: Workstation,
    direction: Literal["upload", "download"],
    local_path: str,
    remote_path: str,
    timeout_s: int = 300,
) -> dict:
    return await asyncio.to_thread(transfer_file_sync, ws, direction, local_path, remote_path, timeout_s)


def _worker_headers(ws: Workstation) -> dict[str, str]:
    token = get_worker_token(ws.id)
    if not token:
        raise RuntimeError(f"No Worker Daemon token configured for '{ws.name}'.")
    return {"Authorization": f"Bearer {token}"}


def _require_worker_url(ws: Workstation) -> str:
    if not ws.worker_url:
        raise RuntimeError(f"No Worker Daemon URL configured for '{ws.name}'.")
    return ws.worker_url.rstrip("/")


async def _worker_request(
    ws: Workstation,
    method: str,
    path: str,
    *,
    json_body: dict | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    base = _require_worker_url(ws)
    headers = _worker_headers(ws)
    async with httpx.AsyncClient(base_url=base, timeout=15.0, transport=transport) as client:
        res = await client.request(method, path, headers=headers, json=json_body)
        if res.status_code >= 400:
            raise RuntimeError(f"Worker returned {res.status_code}: {res.text}")
        return res.json()


async def probe_worker(ws: Workstation, transport: httpx.AsyncBaseTransport | None = None) -> dict:
    return await _worker_request(ws, "GET", "/hardware", transport=transport)


async def submit_worker_job(
    ws: Workstation,
    command: str,
    cwd: str | None = None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    effective_cwd = cwd or ws.default_workdir or None
    return await _worker_request(
        ws,
        "POST",
        "/jobs",
        json_body={"command": command, "cwd": effective_cwd},
        transport=transport,
    )


async def list_worker_jobs(ws: Workstation, transport: httpx.AsyncBaseTransport | None = None) -> list[dict]:
    data = await _worker_request(ws, "GET", "/jobs", transport=transport)
    return data.get("jobs", [])


async def get_worker_job(
    ws: Workstation,
    job_id: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    return await _worker_request(ws, "GET", f"/jobs/{job_id}", transport=transport)


async def cancel_worker_job(
    ws: Workstation,
    job_id: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    return await _worker_request(ws, "POST", f"/jobs/{job_id}/cancel", transport=transport)


async def download_worker_file(
    ws: Workstation,
    job_id: str,
    remote_path: str,
    local_path: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict:
    base = _require_worker_url(ws)
    headers = _worker_headers(ws)
    async with httpx.AsyncClient(base_url=base, timeout=120.0, transport=transport) as client:
        res = await client.get(f"/jobs/{job_id}/file", params={"path": remote_path}, headers=headers)
        if res.status_code >= 400:
            raise RuntimeError(f"Worker returned {res.status_code}: {res.text}")
        target = Path(local_path).expanduser().resolve()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(res.content)
        return {"saved_to": str(target), "bytes": len(res.content)}
