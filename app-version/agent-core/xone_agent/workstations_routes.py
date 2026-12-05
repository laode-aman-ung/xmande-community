"""FastAPI routes for SSH Workstation actuators."""

from __future__ import annotations

from dataclasses import asdict
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from . import actuator_log, experience, local_worker, workstations
from .identity import CurrentUser

router = APIRouter(prefix="/workstations", tags=["workstations"])


class WorkstationUpsertRequest(BaseModel):
    id: str | None = None
    name: str
    host: str = ""
    username: str = ""
    port: int = 22
    os_type: workstations.OsType = "auto"
    identity_file: str = ""
    capabilities: str = ""
    default_workdir: str = ""
    worker_url: str = ""
    worker_token: str | None = None


class WorkstationRunRequest(BaseModel):
    command: str
    cwd: str | None = None
    timeout_s: int = 120


class WorkstationTransferRequest(BaseModel):
    direction: Literal["upload", "download"]
    local_path: str
    remote_path: str
    timeout_s: int = 300


class WorkerJobDownloadRequest(BaseModel):
    remote_path: str
    local_path: str


def _require_ws(user_id: int, ws_id: str) -> workstations.Workstation:
    ws = workstations.get_workstation(user_id, ws_id)
    if ws is None:
        raise HTTPException(status_code=404, detail=f"Workstation '{ws_id}' not found")
    return ws


@router.get("/local-worker/status")
async def get_local_worker_status(user_id: CurrentUser) -> dict:
    return local_worker.local_worker.status()


@router.post("/local-worker/start")
async def start_local_worker(user_id: CurrentUser) -> dict:
    return local_worker.local_worker.start()


@router.post("/local-worker/stop")
async def stop_local_worker(user_id: CurrentUser) -> dict:
    return local_worker.local_worker.stop()


@router.get("")
async def list_workstations(user_id: CurrentUser) -> dict:
    out = []
    for w in workstations.load_workstations(user_id):
        d = asdict(w)
        d["worker_configured"] = bool(w.worker_url and workstations.get_worker_token(w.id))
        out.append(d)
    return {"workstations": experience.rank_items("workstation", out, "id")}


@router.post("")
async def save_workstation(req: WorkstationUpsertRequest, user_id: CurrentUser) -> dict:
    if req.id and workstations.get_workstation(user_id, req.id) is None:
        raise HTTPException(status_code=404, detail=f"Workstation '{req.id}' not found")
    ws = workstations.upsert_workstation(
        user_id,
        ws_id=req.id,
        name=req.name,
        host=req.host,
        username=req.username,
        port=req.port,
        os_type=req.os_type,
        identity_file=req.identity_file,
        capabilities=req.capabilities,
        default_workdir=req.default_workdir,
        worker_url=req.worker_url,
        worker_token=req.worker_token,
    )
    d = asdict(ws)
    d["worker_configured"] = bool(ws.worker_url and workstations.get_worker_token(ws.id))
    return d


@router.delete("/{ws_id}")
async def delete_workstation(ws_id: str, user_id: CurrentUser) -> dict[str, bool]:
    if not workstations.delete_workstation(user_id, ws_id):
        raise HTTPException(status_code=404, detail=f"Workstation '{ws_id}' not found")
    return {"deleted": True}


@router.post("/{ws_id}/probe")
async def probe_workstation(ws_id: str, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    res = await workstations.probe_workstation(ws)
    experience.record_outcome("workstation", ws.id, label=ws.name, success=bool(res.get("reachable")), context="ssh probe")
    return res


@router.post("/{ws_id}/run")
async def run_on_workstation(ws_id: str, req: WorkstationRunRequest, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    res = await workstations.run_ssh_command(ws, req.command, cwd=req.cwd, timeout_s=req.timeout_s)
    ok = res.get("exit_code") == 0
    experience.record_outcome("workstation", ws.id, label=ws.name, success=ok, context=req.command)
    actuator_log.record(user_id, "ssh", "run", {"workstation": ws.name, "command": req.command[:200]}, "user", ok,
                        f"Ran on {ws.name} (exit {res.get('exit_code')})")
    return res


@router.post("/{ws_id}/transfer")
async def transfer_workstation(ws_id: str, req: WorkstationTransferRequest, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    res = await workstations.transfer_file(
        ws,
        direction=req.direction,
        local_path=req.local_path,
        remote_path=req.remote_path,
        timeout_s=req.timeout_s,
    )
    ok = res.get("exit_code") == 0
    experience.record_outcome("workstation", ws.id, label=ws.name, success=ok, context=f"scp {req.direction}")
    actuator_log.record(user_id, "ssh", req.direction, {"workstation": ws.name, "local": req.local_path, "remote": req.remote_path},
                        "user", ok, f"{req.direction.capitalize()} {'to' if req.direction == 'upload' else 'from'} {ws.name}")
    return res


@router.post("/{ws_id}/worker/probe")
async def probe_worker(ws_id: str, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    try:
        res = await workstations.probe_worker(ws)
        experience.record_outcome("workstation", ws.id, label=ws.name, success=True, context="worker probe")
        return res
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("workstation", ws.id, label=ws.name, success=False, context="worker probe")
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{ws_id}/worker/jobs")
async def submit_worker_job(ws_id: str, req: WorkstationRunRequest, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    try:
        res = await workstations.submit_worker_job(ws, req.command, cwd=req.cwd)
        experience.record_outcome("workstation", ws.id, label=ws.name, success=True, context=req.command)
        actuator_log.record(user_id, "ssh", "submit_job", {"workstation": ws.name, "command": req.command[:200]}, "user", True,
                            f"Started a background job on {ws.name}")
        return res
    except Exception as exc:  # noqa: BLE001
        experience.record_outcome("workstation", ws.id, label=ws.name, success=False, context=req.command)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/{ws_id}/worker/jobs")
async def list_worker_jobs(ws_id: str, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    try:
        return {"jobs": await workstations.list_worker_jobs(ws)}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/{ws_id}/worker/jobs/{job_id}")
async def get_worker_job(ws_id: str, job_id: str, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    try:
        return await workstations.get_worker_job(ws, job_id)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{ws_id}/worker/jobs/{job_id}/cancel")
async def cancel_worker_job(ws_id: str, job_id: str, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    try:
        return await workstations.cancel_worker_job(ws, job_id)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/{ws_id}/worker/jobs/{job_id}/download")
async def download_worker_file(ws_id: str, job_id: str, req: WorkerJobDownloadRequest, user_id: CurrentUser) -> dict:
    ws = _require_ws(user_id, ws_id)
    try:
        return await workstations.download_worker_file(ws, job_id, req.remote_path, req.local_path)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=str(exc)) from exc
