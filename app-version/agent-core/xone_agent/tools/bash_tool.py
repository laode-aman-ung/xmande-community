"""Shell execution tool — the first tool the agent gets, before file tools in M3."""

from __future__ import annotations

import asyncio
import json
import shlex
import shutil
import sys
from typing import Any

from .. import background_tasks, workspace_sandbox
from .base import Tool

_MAX_OUTPUT_CHARS = 20_000
_DEFAULT_TIMEOUT_S = 30


async def run_shell(
    command: str,
    timeout_s: int = _DEFAULT_TIMEOUT_S,
    cwd: str | None = None,
    *,
    shell: str | None = None,
) -> dict[str, Any]:
    """Run a shell command and return structured output. Shared by BashTool and the Terminal app."""
    safe, reason = workspace_sandbox.check_bash_command_safety(command)
    if not safe:
        return {"exit_code": 1, "stdout": "", "stderr": reason or "Blocked command.", "timed_out": False}
    if shell == "powershell" and sys.platform == "win32":
        ps_exe = shutil.which("pwsh") or shutil.which("powershell.exe") or "powershell.exe"
        proc = await asyncio.create_subprocess_exec(
            ps_exe,
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd or None,
        )
    elif shell == "wsl" and sys.platform == "win32":
        wsl_exe = shutil.which("wsl.exe") or "wsl.exe"
        is_posix_cwd = bool(cwd and (cwd.startswith("/") or cwd == "~"))
        bash_cmd = f"cd {shlex.quote(cwd)} && {command}" if is_posix_cwd and cwd != "~" else command
        proc = await asyncio.create_subprocess_exec(
            wsl_exe,
            "--",
            "bash",
            "-lc",
            bash_cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=None if is_posix_cwd else (cwd or None),
        )
    else:
        proc = await asyncio.create_subprocess_shell(
            command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd or None,
        )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout_s)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.wait()
        return {"exit_code": None, "stdout": "", "stderr": "", "timed_out": True}

    return {
        "exit_code": proc.returncode,
        "stdout": stdout_b.decode(errors="replace"),
        "stderr": stderr_b.decode(errors="replace"),
        "timed_out": False,
    }


class BashTool(Tool):
    name = "bash"
    description = (
        "Run a shell command on the user's machine and return its stdout/stderr. "
        "Use for listing files, running scripts, checking status, etc. "
        "For anything likely to run more than ~1-2 minutes — simulations (MD production runs, "
        "renders), long builds/installs, batch/training jobs — set background=true and poll with "
        "wait_background_tasks/list_background_tasks instead. A synchronous call holds this turn's "
        "single connection open for the whole duration; on a long, CPU-heavy run that connection "
        "can drop (the user sees 'lost connection to the agent server') even though the command "
        "itself would have finished fine — background tasks keep running server-side regardless "
        "and survive that."
    )
    parameters = {
        "type": "object",
        "properties": {
            "command": {"type": "string", "description": "The shell command to run."},
            "timeout_s": {
                "type": "integer",
                "description": "Max seconds to allow the command to run (default 30).",
            },
            "background": {
                "type": "boolean",
                "description": "If true, start the command in the background and return task_id immediately.",
            },
        },
        "required": ["command"],
    }

    def __init__(self, cwd: str | None = None, session_key: str = "") -> None:
        self._cwd = cwd
        self._session_key = session_key

    async def run_streaming(self, arguments: dict[str, Any], on_chunk: Any) -> str:
        command = arguments["command"]
        safe, reason = workspace_sandbox.check_bash_command_safety(command)
        if not safe:
            return f"Blocked by command guard: {reason}"
        timeout_s = int(arguments.get("timeout_s") or _DEFAULT_TIMEOUT_S)
        if arguments.get("background"):
            bg = background_tasks.start_bash_background(
                command,
                cwd=self._cwd,
                timeout_s=int(arguments.get("timeout_s") or 120),
                session_key=self._session_key,
            )
            return json.dumps({"task_id": bg.task_id, "kind": "bash", "status": bg.status})
        proc = await asyncio.create_subprocess_shell(
            command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=self._cwd or None,
            env=workspace_sandbox.sandbox_env_for(self._session_key),
        )
        out_chunks: list[str] = []
        err_chunks: list[str] = []

        async def _drain(stream: asyncio.StreamReader | None, target: list[str], prefix: str = "") -> None:
            if stream is None:
                return
            while True:
                line = await stream.readline()
                if not line:
                    break
                text = line.decode(errors="replace")
                target.append(text)
                if on_chunk is not None:
                    on_chunk(f"{prefix}{text}" if prefix else text)

        try:
            await asyncio.wait_for(
                asyncio.gather(_drain(proc.stdout, out_chunks), _drain(proc.stderr, err_chunks, "[stderr] "), proc.wait()),
                timeout=timeout_s,
            )
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return f"[timed out after {timeout_s}s]"

        output = f"exit code: {proc.returncode}\nstdout:\n{''.join(out_chunks)}\nstderr:\n{''.join(err_chunks)}"
        if len(output) > _MAX_OUTPUT_CHARS:
            output = output[:_MAX_OUTPUT_CHARS] + "\n[...output truncated...]"
        return output

    async def run(self, arguments: dict[str, Any]) -> str:
        return await self.run_streaming(arguments, None)


class RunPythonInlineTool(Tool):
    name = "run_python_inline"
    description = (
        "Execute Python code directly in memory via stdin pipe without creating or editing any .py file on disk. "
        "Use this by default for calculations, data analysis, CSV/JSON/text processing, and one-off scripts."
    )
    parameters = {
        "type": "object",
        "properties": {
            "code": {"type": "string", "description": "Python source code to execute inline via stdin."},
            "timeout_s": {
                "type": "integer",
                "description": "Max seconds to allow execution (default 30).",
            },
        },
        "required": ["code"],
    }

    def __init__(self, cwd: str | None = None, session_key: str = "") -> None:
        self._cwd = cwd
        self._session_key = session_key

    async def run_streaming(self, arguments: dict[str, Any], on_chunk: Any) -> str:
        code = arguments.get("code")
        if not isinstance(code, str) or not code.strip():
            return "Error: missing required non-empty argument 'code'."
        timeout_s = int(arguments.get("timeout_s") or _DEFAULT_TIMEOUT_S)

        proc = await asyncio.create_subprocess_exec(
            sys.executable,
            "-u",
            "-",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=self._cwd or None,
            env=workspace_sandbox.sandbox_env_for(self._session_key),
        )
        assert proc.stdin is not None
        proc.stdin.write(code.encode("utf-8"))
        await proc.stdin.drain()
        proc.stdin.close()

        out_chunks: list[str] = []
        err_chunks: list[str] = []

        async def _drain(stream: asyncio.StreamReader | None, target: list[str], prefix: str = "") -> None:
            if stream is None:
                return
            while True:
                line = await stream.readline()
                if not line:
                    break
                text = line.decode(errors="replace")
                target.append(text)
                if on_chunk is not None:
                    on_chunk(f"{prefix}{text}" if prefix else text)

        try:
            await asyncio.wait_for(
                asyncio.gather(_drain(proc.stdout, out_chunks), _drain(proc.stderr, err_chunks, "[stderr] "), proc.wait()),
                timeout=timeout_s,
            )
        except asyncio.TimeoutError:
            proc.kill()
            await proc.wait()
            return f"[timed out after {timeout_s}s]"

        output = f"exit code: {proc.returncode}\nstdout:\n{''.join(out_chunks)}\nstderr:\n{''.join(err_chunks)}"
        if len(output) > _MAX_OUTPUT_CHARS:
            output = output[:_MAX_OUTPUT_CHARS] + "\n[...output truncated...]"
        return output

    async def run(self, arguments: dict[str, Any]) -> str:
        return await self.run_streaming(arguments, None)
