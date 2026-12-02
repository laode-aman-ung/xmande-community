from __future__ import annotations

import pytest

from xone_agent.tools.file_tools import WriteFileTool


@pytest.mark.asyncio
async def test_write_file_relative_path_uses_workspace_cwd(tmp_path):
    tool = WriteFileTool(cwd=str(tmp_path))
    result = await tool.run({"path": "sub/hello.txt", "content": "Halo XONE"})

    saved = tmp_path / "sub" / "hello.txt"
    assert saved.exists()
    assert saved.read_text(encoding="utf-8") == "Halo XONE"
    assert str(saved) in result


@pytest.mark.asyncio
async def test_write_file_absolute_path(tmp_path):
    target = tmp_path / "direct.md"
    tool = WriteFileTool(cwd=str(tmp_path / "other"))
    result = await tool.run({"path": str(target), "content": "# Judul"})

    assert target.exists()
    assert target.read_text(encoding="utf-8") == "# Judul"
    assert str(target) in result


@pytest.mark.asyncio
async def test_write_file_missing_arguments_returns_error(tmp_path):
    tool = WriteFileTool(cwd=str(tmp_path))
    assert "Error" in await tool.run({"content": "tanpa path"})
    assert "Error" in await tool.run({"path": "a.txt"})
