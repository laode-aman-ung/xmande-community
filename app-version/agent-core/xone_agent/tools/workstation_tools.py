"""Agent tools for offloading heavy tasks to SSH Workstations (Linux/Windows)."""

from __future__ import annotations

import json
from dataclasses import asdict
from typing import Any

from .. import experience, workstations
from .base import Tool


class _UserTool(Tool):
    def __init__(self, user_id: int | None = None) -> None:
        self._user_id = user_id


class ListWorkstationsTool(_UserTool):
    name = "list_workstations"
    description = "List configured SSH Workstations (ordered by past experience priority)."
    parameters: dict[str, Any] = {"type": "object", "properties": {}}

    async def run(self, **_kwargs: Any) -> str:
        items = [asdict(w) for w in workstations.load_workstations(self._user_id)]
        return json.dumps({"workstations": experience.rank_items("workstation", items, "id")})


class WorkstationStatusTool(_UserTool):
    name = "workstation_status"
    description = (
        "Check SSH connectivity and hardware resources (OS, RAM, GPU via nvidia-smi) on a configured Workstation."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "workstation_id": {"type": "string", "description": "Workstation ID from list_workstations."},
        },
        "required": ["workstation_id"],
    }

    async def run(self, workstation_id: str) -> str:
        ws = workstations.get_workstation(self._user_id, workstation_id)
        if ws is None:
            return json.dumps({"error": f"Workstation '{workstation_id}' not found."})
        res = await workstations.probe_workstation(ws)
        return json.dumps({"workstation_id": ws.id, "name": ws.name, **res})


class WorkstationRunTool(_UserTool):
    name = "workstation_run"
    description = (
        "Stage a remote command to run on a configured SSH Workstation by showing a confirmation card in the UI. "
        "Never executes silently — the user reviews and clicks Run."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "workstation_id": {"type": "string", "description": "Workstation ID from list_workstations."},
            "command": {"type": "string", "description": "Shell/PowerShell command to execute on the workstation."},
            "cwd": {"type": "string", "description": "Optional remote working directory."},
        },
        "required": ["workstation_id", "command"],
    }

    async def run(self, workstation_id: str, command: str, cwd: str | None = None) -> str:
        ws = workstations.get_workstation(self._user_id, workstation_id)
        if ws is None:
            return json.dumps({"error": f"Workstation '{workstation_id}' not found."})
        return json.dumps(
            {
                "ui_action": "workstation_run",
                "workstation_id": ws.id,
                "workstation_name": ws.name,
                "command": command,
                "cwd": cwd or ws.default_workdir or None,
            }
        )


class WorkstationTransferTool(_UserTool):
    name = "workstation_transfer"
    description = (
        "Stage a file or directory transfer (upload or download via SCP) between this machine and an SSH Workstation "
        "by showing a confirmation card in the UI."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "workstation_id": {"type": "string", "description": "Workstation ID from list_workstations."},
            "direction": {"type": "string", "enum": ["upload", "download"]},
            "local_path": {"type": "string", "description": "Local file or directory path."},
            "remote_path": {"type": "string", "description": "Remote file or directory path on the workstation."},
        },
        "required": ["workstation_id", "direction", "local_path", "remote_path"],
    }

    async def run(self, workstation_id: str, direction: str, local_path: str, remote_path: str) -> str:
        ws = workstations.get_workstation(self._user_id, workstation_id)
        if ws is None:
            return json.dumps({"error": f"Workstation '{workstation_id}' not found."})
        return json.dumps(
            {
                "ui_action": "workstation_transfer",
                "workstation_id": ws.id,
                "workstation_name": ws.name,
                "direction": direction,
                "local_path": local_path,
                "remote_path": remote_path,
            }
        )


class WorkstationSubmitJobTool(_UserTool):
    name = "workstation_submit_job"
    description = (
        "Stage an asynchronous background job for a Workstation's XMANDE Remote Worker Daemon "
        "(survives laptop sleep/disconnect) by showing a confirmation card in the UI."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "workstation_id": {"type": "string", "description": "Workstation ID from list_workstations."},
            "command": {"type": "string", "description": "Heavy command to run in the background."},
            "cwd": {"type": "string", "description": "Optional remote working directory."},
        },
        "required": ["workstation_id", "command"],
    }

    async def run(self, workstation_id: str, command: str, cwd: str | None = None) -> str:
        ws = workstations.get_workstation(self._user_id, workstation_id)
        if ws is None:
            return json.dumps({"error": f"Workstation '{workstation_id}' not found."})
        return json.dumps(
            {
                "ui_action": "workstation_submit_job",
                "workstation_id": ws.id,
                "workstation_name": ws.name,
                "command": command,
                "cwd": cwd or ws.default_workdir or None,
            }
        )


class WorkstationJobStatusTool(_UserTool):
    name = "workstation_job_status"
    description = (
        "List background jobs or inspect a specific job's status and log tail on a Workstation's Remote Worker Daemon."
    )
    parameters: dict[str, Any] = {
        "type": "object",
        "properties": {
            "workstation_id": {"type": "string", "description": "Workstation ID from list_workstations."},
            "job_id": {"type": "string", "description": "Optional job ID; omit to list recent jobs."},
        },
        "required": ["workstation_id"],
    }

    async def run(self, workstation_id: str, job_id: str | None = None) -> str:
        ws = workstations.get_workstation(self._user_id, workstation_id)
        if ws is None:
            return json.dumps({"error": f"Workstation '{workstation_id}' not found."})
        if job_id:
            return json.dumps(await workstations.get_worker_job(ws, job_id))
        return json.dumps({"jobs": await workstations.list_worker_jobs(ws)})
