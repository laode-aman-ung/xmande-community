from __future__ import annotations

import pytest

from xone_agent.llm.base import Done, LLMProvider, Message, TextDelta
from xone_agent.tools.file_tools import (
    EditFileTool,
    GlobFilesTool,
    GrepSearchTool,
    ReadFileTool,
    WriteFileTool,
)
from xone_agent.tools.subagent_tool import InvokeSubagentTool
from xone_agent.tools.ui_tools import ShowArtifactTool


@pytest.mark.asyncio
async def test_read_edit_glob_grep_tools(tmp_path):
    ws = tmp_path / "repo"
    ws.mkdir()
    (ws / "node_modules").mkdir()
    (ws / "node_modules" / "ignored.py").write_text("target_symbol = 1\n", encoding="utf-8")

    write = WriteFileTool(cwd=str(ws))
    read = ReadFileTool(cwd=str(ws))
    edit = EditFileTool(cwd=str(ws))
    glob = GlobFilesTool(cwd=str(ws))
    grep = GrepSearchTool(cwd=str(ws))

    await write.run({"path": "src/app.py", "content": "a = 1\nb = 2\nc = 3\n"})
    r1 = await read.run({"path": "src/app.py", "start_line": 2, "end_line": 3})
    assert "2: b = 2" in r1
    assert "3: c = 3" in r1
    assert "1: a = 1" not in r1

    e1 = await edit.run({"path": "src/app.py", "target": "b = 2", "replacement": "b = 20"})
    assert "replaced 1 occurrence(s)" in e1
    assert "b = 20" in (ws / "src" / "app.py").read_text(encoding="utf-8")

    e_missing = await edit.run({"path": "src/app.py", "target": "not_here", "replacement": "x"})
    assert e_missing.startswith("Error: target text not found")

    await write.run({"path": "src/dup.py", "content": "x = 1\nx = 1\n"})
    e_ambig = await edit.run({"path": "src/dup.py", "target": "x = 1", "replacement": "x = 2"})
    assert "matched 2 times" in e_ambig
    e_all = await edit.run({"path": "src/dup.py", "target": "x = 1", "replacement": "x = 2", "replace_all": True})
    assert "replaced 2 occurrence(s)" in e_all

    g1 = await glob.run({"pattern": "**/*.py"})
    assert "src/app.py" in g1
    assert "ignored.py" not in g1

    s1 = await grep.run({"pattern": r"b\s*=\s*20", "glob": "*.py"})
    assert "src/app.py:2: b = 20" in s1
    assert "ignored.py" not in s1


class _FakeSubagentProvider(LLMProvider):
    def __init__(self) -> None:
        self.seen_tool_names: list[str] = []

    async def stream_chat(self, messages: list[Message], tools, system=None):
        self.seen_tool_names = [t.name for t in tools]
        yield TextDelta(text="Subagent inspected workspace successfully.")
        yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_invoke_subagent_read_only_and_depth_guard(tmp_path):
    provider = _FakeSubagentProvider()
    base_tools = [
        ReadFileTool(cwd=str(tmp_path)),
        WriteFileTool(cwd=str(tmp_path)),
        EditFileTool(cwd=str(tmp_path)),
    ]
    sub = InvokeSubagentTool(provider=provider, tools=base_tools)
    res = await sub.run({"role": "Code Researcher", "prompt": "Check files", "mode": "read_only"})
    assert "Subagent 'Code Researcher'" in res
    assert "Subagent inspected workspace successfully." in res
    assert "read_file" in provider.seen_tool_names
    assert "write_file" not in provider.seen_tool_names
    assert "edit_file" not in provider.seen_tool_names

    nested = InvokeSubagentTool(provider=provider, tools=base_tools, depth=1)
    res_nested = await nested.run({"role": "Nested", "prompt": "Test"})
    assert "disabled" in res_nested


@pytest.mark.asyncio
async def test_show_artifact_tool():
    art = ShowArtifactTool()
    res = await art.run({"title": "Demo Chart", "kind": "html", "content": "<h1>Hi</h1>"})
    assert 'Displayed interactive html artifact "Demo Chart"' in res
