from __future__ import annotations

import pytest

from xone_agent.agent import Agent
from xone_agent.llm.base import Done, LLMProvider, ProviderInfo, TextDelta, ToolCall, ToolCallEvent, ToolResultEvent
from xone_agent.tools.bash_tool import RunPythonInlineTool


class _InlineAnalysisProvider(LLMProvider):
    info = ProviderInfo(name="fake-inline", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self) -> None:
        self.calls = 0

    async def stream_chat(self, messages, tools, system=None):
        self.calls += 1
        if self.calls == 1:
            code = (
                "import csv\n"
                "with open('data.csv', newline='', encoding='utf-8') as f:\n"
                "    vals = [float(r['nilai']) for r in csv.DictReader(f)]\n"
                "print(f'rata_rata={sum(vals)/len(vals):.2f}')\n"
            )
            yield ToolCallEvent(tool_call=ToolCall(id="call_py", name="run_python_inline", arguments={"code": code}))
            yield Done(stop_reason="tool_use")
        else:
            yield TextDelta(text="Rata-rata nilai adalah 20.00.")
            yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_run_python_inline_executes_without_creating_py_files(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    ws = tmp_path / "workspace"
    ws.mkdir()

    tool = RunPythonInlineTool(cwd=str(ws), session_key="u1:t_inline")
    out = await tool.run(
        {
            "code": "import sys\nprint('hello inline')\nprint('warn msg', file=sys.stderr)\n",
        }
    )

    assert "exit code: 0" in out
    assert "hello inline" in out
    assert "warn msg" in out
    assert list(ws.rglob("*.py")) == []


@pytest.mark.asyncio
async def test_agent_data_analysis_simulation_leaves_zero_py_files(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    ws = tmp_path / "analysis_ws"
    ws.mkdir()
    (ws / "data.csv").write_text("item,nilai\nA,10\nB,20\nC,30\n", encoding="utf-8")

    provider = _InlineAnalysisProvider()
    tool = RunPythonInlineTool(cwd=str(ws), session_key="u1:t_sim")
    agent = Agent(provider=provider, tools=[tool], cwd=str(ws), session_key="u1:t_sim")

    events = [e async for e in agent.run([], "Hitung rata-rata kolom nilai di data.csv")]

    tool_results = [e for e in events if isinstance(e, ToolResultEvent)]
    assert len(tool_results) == 1
    assert "exit code: 0" in tool_results[0].result
    assert "rata_rata=20.00" in tool_results[0].result
    assert events[-1].stop_reason == "end_turn"
    assert list(ws.rglob("*.py")) == []
