"""XMANDE Remote Worker Daemon — lightweight HTTP job runner for heavy Workstation tasks.

Run on a remote Linux/Windows Workstation:
    uv run python -m xone_agent.worker_daemon --host 0.0.0.0 --port 8770 --token <secret>

Provides an async background job queue so the XMANDE laptop can submit heavy jobs
(ML training, rendering, large builds), disconnect/sleep, and later poll status,
read logs, cancel jobs, or download output artifacts.
"""

from __future__ import annotations

import argparse
import hmac
import json
import os
import platform
import secrets
import shutil
import subprocess
import sys
import threading
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .paths import data_dir

JobStatus = Literal["running", "completed", "failed", "cancelled"]


@dataclass
class WorkerJob:
    id: str
    command: str
    cwd: str | None
    status: JobStatus
    pid: int | None
    exit_code: int | None
    started_at: float
    finished_at: float | None
    log_path: str


def _jobs_dir() -> Path:
    d = data_dir() / "worker_jobs"
    d.mkdir(parents=True, exist_ok=True)
    return d


class JobManager:
    """Thread-safe subprocess job queue backed by per-job log files."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._jobs: dict[str, WorkerJob] = {}
        self._procs: dict[str, subprocess.Popen[bytes]] = {}

    def submit(self, command: str, cwd: str | None = None) -> WorkerJob:
        job_id = f"job-{int(time.time())}-{uuid.uuid4().hex[:6]}"
        log_path = _jobs_dir() / f"{job_id}.log"
        log_file = open(log_path, "wb")  # noqa: SIM115

        proc = subprocess.Popen(
            command,
            shell=True,
            cwd=cwd or None,
            stdout=log_file,
            stderr=subprocess.STDOUT,
        )

        job = WorkerJob(
            id=job_id,
            command=command,
            cwd=cwd,
            status="running",
            pid=proc.pid,
            exit_code=None,
            started_at=time.time(),
            finished_at=None,
            log_path=str(log_path),
        )
        with self._lock:
            self._jobs[job_id] = job
            self._procs[job_id] = proc

        def _wait() -> None:
            try:
                rc = proc.wait()
            finally:
                log_file.close()
            with self._lock:
                cur = self._jobs.get(job_id)
                if cur is not None:
                    cur.exit_code = rc
                    cur.finished_at = time.time()
                    if cur.status != "cancelled":
                        cur.status = "completed" if rc == 0 else "failed"
                self._procs.pop(job_id, None)

        threading.Thread(target=_wait, name=f"wait-{job_id}", daemon=True).start()
        return job

    def list_jobs(self) -> list[WorkerJob]:
        with self._lock:
            return sorted(self._jobs.values(), key=lambda j: j.started_at, reverse=True)

    def get_job(self, job_id: str) -> WorkerJob | None:
        with self._lock:
            return self._jobs.get(job_id)

    def read_log_tail(self, job: WorkerJob, max_bytes: int = 16_000) -> str:
        path = Path(job.log_path)
        if not path.is_file():
            return ""
        raw = path.read_bytes()
        if len(raw) > max_bytes:
            raw = raw[-max_bytes:]
        return raw.decode(errors="replace")

    def cancel(self, job_id: str) -> WorkerJob | None:
        with self._lock:
            job = self._jobs.get(job_id)
            proc = self._procs.get(job_id)
            if job is None:
                return None
            if proc is not None and proc.poll() is None:
                job.status = "cancelled"
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
            return job


def _hardware_info() -> dict:
    gpus: list[str] = []
    if shutil.which("nvidia-smi"):
        try:
            out = subprocess.check_output(
                [
                    "nvidia-smi",
                    "--query-gpu=name,memory.used,memory.total,utilization.gpu",
                    "--format=csv,noheader",
                ],
                text=True,
                timeout=5,
            )
            gpus = [line.strip() for line in out.splitlines() if line.strip()]
        except Exception:  # noqa: BLE001
            pass

    return {
        "hostname": platform.node(),
        "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "cpu_count": os.cpu_count(),
        "gpus": gpus,
        "python": sys.version.split()[0],
    }


class SubmitJobRequest(BaseModel):
    command: str
    cwd: str | None = None


def create_worker_app(token: str) -> FastAPI:
    """Build the FastAPI app for a XMANDE Remote Worker Daemon."""
    worker_app = FastAPI(title="xone-worker", version="0.1.0")
    manager = JobManager()

    def _require_auth(authorization: str | None = Header(default=None)) -> None:
        expected = f"Bearer {token}"
        if not authorization or not hmac.compare_digest(authorization, expected):
            raise HTTPException(status_code=401, detail="Invalid or missing worker token.")

    @worker_app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @worker_app.get("/hardware", dependencies=[Depends(_require_auth)])
    def hardware() -> dict:
        return _hardware_info()

    @worker_app.post("/jobs", dependencies=[Depends(_require_auth)])
    def submit_job(req: SubmitJobRequest) -> dict:
        job = manager.submit(req.command, cwd=req.cwd)
        return asdict(job)

    @worker_app.get("/jobs", dependencies=[Depends(_require_auth)])
    def list_jobs() -> dict:
        return {"jobs": [asdict(j) for j in manager.list_jobs()]}

    @worker_app.get("/jobs/{job_id}", dependencies=[Depends(_require_auth)])
    def get_job(job_id: str, tail_bytes: int = Query(default=16_000, ge=256, le=200_000)) -> dict:
        job = manager.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Job not found")
        return {**asdict(job), "log_tail": manager.read_log_tail(job, max_bytes=tail_bytes)}

    @worker_app.post("/jobs/{job_id}/cancel", dependencies=[Depends(_require_auth)])
    def cancel_job(job_id: str) -> dict:
        job = manager.cancel(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Job not found")
        return asdict(job)

    @worker_app.get("/jobs/{job_id}/file", dependencies=[Depends(_require_auth)])
    def download_job_file(job_id: str, path: str = Query(...)) -> FileResponse:
        job = manager.get_job(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Job not found")
        target = Path(path)
        if not target.is_absolute() and job.cwd:
            target = Path(job.cwd) / target
        target = target.resolve()
        if not target.is_file():
            raise HTTPException(status_code=404, detail=f"File not found: {path}")
        return FileResponse(target, filename=target.name)

    return worker_app


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="XMANDE Remote Worker Daemon")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8770)
    parser.add_argument("--token", default=os.environ.get("XONE_WORKER_TOKEN", ""))
    args = parser.parse_args()

    token = args.token or secrets.token_urlsafe(24)
    print(json.dumps({"xone_worker": "ready", "host": args.host, "port": args.port, "token": token}), flush=True)
    uvicorn.run(create_worker_app(token), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
