from __future__ import annotations

import json
import subprocess

import pytest

from xone_agent import workstations
from xone_agent.tools.workstation_tools import (
    ListWorkstationsTool,
    WorkstationJobStatusTool,
    WorkstationRunTool,
    WorkstationStatusTool,
    WorkstationSubmitJobTool,
    WorkstationTransferTool,
)
from xone_agent.worker_daemon import create_worker_app


def test_workstation_crud_persistence(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    ws = workstations.upsert_workstation(
        1, name="Lab GPU",
        host="192.168.1.50",
        username="ubuntu",
        port=2222,
        os_type="linux",
        capabilities="RTX 4090",
        default_workdir="/home/ubuntu/jobs",
    )
    loaded = workstations.load_workstations(1)
    assert len(loaded) == 1
    assert loaded[0].id == ws.id
    assert loaded[0].port == 2222
    assert workstations.load_workstations(2) == []  # another XONE user's list is separate
    assert workstations.delete_workstation(2, ws.id) is False
    assert workstations.delete_workstation(1, ws.id) is True
    assert workstations.load_workstations(1) == []


def test_workstation_ssh_run_and_transfer_argv(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    ws = workstations.upsert_workstation(
        1, name="Win Server",
        host="10.0.0.10",
        username="admin",
        port=22,
        os_type="windows",
        identity_file="C:\\keys\\id_ed25519",
        default_workdir="D:\\jobs",
    )

    calls: list[list[str]] = []

    def fake_run(argv, capture_output=True, text=True, timeout=120):
        calls.append(list(argv))
        return subprocess.CompletedProcess(argv, 0, stdout="ok\n", stderr="")

    monkeypatch.setattr(subprocess, "run", fake_run)

    res = workstations.run_ssh_command_sync(ws, "nvidia-smi")
    assert res["exit_code"] == 0
    assert calls[0][0] == "ssh"
    assert "-i" in calls[0]
    assert "admin@10.0.0.10" in calls[0]
    assert 'cd /d "D:\\jobs" && nvidia-smi' in calls[0][-1]

    tr = workstations.transfer_file_sync(ws, "upload", "C:\\local.zip", "D:\\jobs\\local.zip")
    assert tr["exit_code"] == 0
    assert calls[1][0] == "scp"
    assert "-r" in calls[1]
    assert calls[1][-2] == "C:\\local.zip"
    assert calls[1][-1] == "admin@10.0.0.10:D:\\jobs\\local.zip"


@pytest.mark.asyncio
async def test_workstation_agent_tools(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    ws = workstations.upsert_workstation(1, name="GPU Box", host="10.0.0.5", username="ml", os_type="linux")

    listed = json.loads(await ListWorkstationsTool(user_id=1).invoke({}))
    assert len(listed["workstations"]) == 1

    monkeypatch.setattr(
        workstations,
        "probe_workstation",
        lambda _w: _async_val({"reachable": True, "exit_code": 0, "summary": "Linux x86_64", "duration_s": 0.2}),
    )
    status = json.loads(await WorkstationStatusTool(user_id=1).invoke({"workstation_id": ws.id}))
    assert status["reachable"] is True

    staged_run = json.loads(await WorkstationRunTool(user_id=1).invoke({"workstation_id": ws.id, "command": "python train.py"}))
    assert "error" in json.loads(await WorkstationRunTool(user_id=2).invoke({"workstation_id": ws.id, "command": "x"}))
    assert staged_run["ui_action"] == "workstation_run"
    assert staged_run["workstation_name"] == "GPU Box"

    staged_tr = json.loads(
        await WorkstationTransferTool(user_id=1).invoke(
            {"workstation_id": ws.id, "direction": "download", "local_path": "C:\\out.pt", "remote_path": "/tmp/out.pt"}
        )
    )
    assert staged_tr["ui_action"] == "workstation_transfer"
    assert staged_tr["direction"] == "download"

    staged_job = json.loads(await WorkstationSubmitJobTool(user_id=1).invoke({"workstation_id": ws.id, "command": "python eval.py"}))
    assert staged_job["ui_action"] == "workstation_submit_job"


@pytest.mark.asyncio
async def test_worker_daemon_auth_and_job_lifecycle(monkeypatch, tmp_path):
    import sys
    import time
    from fastapi.testclient import TestClient

    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    app = create_worker_app("secret-worker-token")
    client = TestClient(app)

    assert client.get("/health").status_code == 200
    assert client.get("/hardware").status_code == 401

    headers = {"Authorization": "Bearer secret-worker-token"}
    hw = client.get("/hardware", headers=headers)
    assert hw.status_code == 200
    assert hw.json()["cpu_count"] >= 1

    out_file = tmp_path / "result.txt"
    cmd = f'"{sys.executable}" -c "from pathlib import Path; Path(r\'{out_file}\').write_text(\'done\'); print(\'worker-ok\')"'
    sub = client.post("/jobs", headers=headers, json={"command": cmd, "cwd": str(tmp_path)})
    assert sub.status_code == 200
    job_id = sub.json()["id"]

    # Wait briefly for the short Python command to finish
    detail = {}
    for _ in range(30):
        detail = client.get(f"/jobs/{job_id}", headers=headers).json()
        if detail["status"] != "running":
            break
        time.sleep(0.1)

    assert detail["status"] == "completed"
    assert detail["exit_code"] == 0
    assert "worker-ok" in detail["log_tail"]

    dl = client.get(f"/jobs/{job_id}/file", headers=headers, params={"path": "result.txt"})
    assert dl.status_code == 200
    assert dl.content == b"done"


@pytest.mark.asyncio
async def test_workstation_job_status_tool(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    ws = workstations.upsert_workstation(
        1, name="Worker Box",
        host="10.0.0.9",
        username="ml",
        worker_url="http://10.0.0.9:8770",
        worker_token="tok-123",
    )
    monkeypatch.setattr(workstations, "list_worker_jobs", lambda _w: _async_val([{"id": "job-1", "status": "running"}]))
    res = json.loads(await WorkstationJobStatusTool(user_id=1).invoke({"workstation_id": ws.id}))
    assert res["jobs"][0]["id"] == "job-1"


async def _async_val(val):
    return val


def test_workstation_routes_need_login_and_are_per_user(monkeypatch, tmp_path):
    from conftest import login_headers
    from fastapi.testclient import TestClient

    from xone_agent import actuator_log
    from xone_agent.server import app

    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    client = TestClient(app)
    assert client.get("/workstations").status_code == 401
    created = client.post("/workstations", json={"name": "Pi", "host": "10.0.0.7", "username": "pi"}, headers=login_headers(1)).json()
    assert client.get("/workstations", headers=login_headers(2)).json()["workstations"] == []
    assert client.post(f"/workstations/{created['id']}/run", json={"command": "ls"}, headers=login_headers(2)).status_code == 404
    # Another user can't overwrite it by guessing its id either.
    assert client.post("/workstations", json={"id": created["id"], "name": "x"}, headers=login_headers(2)).status_code == 404

    monkeypatch.setattr(workstations, "run_ssh_command", lambda ws, cmd, cwd=None, timeout_s=120: _async_val({"exit_code": 0, "stdout": "ok"}))
    assert client.post(f"/workstations/{created['id']}/run", json={"command": "ls"}, headers=login_headers(1)).json()["exit_code"] == 0
    entry = actuator_log.read_log(1)[0]
    assert entry["actuator"] == "ssh" and entry["source"] == "user" and entry["ok"]


def test_old_shared_list_moves_to_the_first_user(monkeypatch, tmp_path):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    (tmp_path / "workstations.json").write_text(json.dumps([{"id": "ws-1", "name": "Old", "host": "h", "username": "u"}]), encoding="utf-8")
    assert [w.name for w in workstations.load_workstations(5)] == ["Old"]
    assert workstations.load_workstations(6) == []
