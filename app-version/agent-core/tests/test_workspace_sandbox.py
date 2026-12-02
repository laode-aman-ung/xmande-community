from pathlib import Path

import pytest

from xone_agent import workspace_sandbox
from xone_agent.tools.bash_tool import BashTool
from xone_agent.tools.file_tools import WriteFileTool


def test_scratch_dir_and_cleanup(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    sdir = workspace_sandbox.scratch_dir_for("u1:thread-abc")
    assert sdir.is_dir()
    (sdir / "temp_script.py").write_text("print(1)", encoding="utf-8")
    assert workspace_sandbox.cleanup_scratch("u1:thread-abc") == 1
    assert not sdir.exists()


def test_write_boundary_allows_workspace_and_scratch_blocks_outside(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    ws = tmp_path / "workspace"
    ws.mkdir()

    ok_ws, _ = workspace_sandbox.is_within_allowed_write_roots(ws / "src" / "app.py", str(ws), "u1:t1")
    assert ok_ws is True

    scratch = workspace_sandbox.scratch_dir_for("u1:t1")
    ok_scratch, _ = workspace_sandbox.is_within_allowed_write_roots(scratch / "helper.py", str(ws), "u1:t1")
    assert ok_scratch is True

    outside = tmp_path / "outside" / "evil.txt"
    ok_out, msg = workspace_sandbox.is_within_allowed_write_roots(outside, str(ws), "u1:t1")
    assert ok_out is False
    assert "Blocked write outside active workspace" in msg


def test_command_safety_blocks_destructive_commands():
    for bad in ("rm -rf /", "rm -rf ~", "mkfs.ext4 /dev/sda1", "dd if=/dev/zero of=/dev/sda"):
        ok, reason = workspace_sandbox.check_bash_command_safety(bad)
        assert ok is False
        assert reason

    ok, reason = workspace_sandbox.check_bash_command_safety("python -m pytest tests/")
    assert ok is True
    assert reason is None


@pytest.mark.asyncio
async def test_write_file_tool_respects_boundary_and_bash_sets_scratch_env(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    ws = tmp_path / "proj"
    ws.mkdir()

    writer = WriteFileTool(cwd=str(ws), session_key="u1:t2", enforce_boundary=True)
    blocked = await writer.run({"path": str(tmp_path / "escape.txt"), "content": "nope"})
    assert blocked.startswith("Error: Blocked write outside active workspace")

    bash = BashTool(cwd=str(ws), session_key="u1:t2")
    out = await bash.run({"command": 'python -c "import os; print(os.environ.get(\'XONE_SCRATCH_DIR\', \'\'))"'})
    assert "exit code: 0" in out
    assert "scratch" in out
