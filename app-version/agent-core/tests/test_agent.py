from __future__ import annotations

from collections.abc import AsyncIterator

import pytest

from xone_agent.agent import Agent
from xone_agent.llm.base import (
    AgentEvent,
    Done,
    LLMProvider,
    Message,
    ProviderInfo,
    TextDelta,
    ToolCall,
    ToolCallEvent,
    ToolResultEvent,
)
from xone_agent.tools.base import Tool


class EchoTool(Tool):
    name = "echo"
    description = "Echoes back its input."
    parameters = {
        "type": "object",
        "properties": {"text": {"type": "string"}},
        "required": ["text"],
    }

    async def run(self, arguments: dict) -> str:
        return f"echo: {arguments['text']}"


class FakeProvider(LLMProvider):
    """Replays a scripted sequence of turns, one list of events per call."""

    info = ProviderInfo(name="fake", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self, turns: list[list[AgentEvent]]) -> None:
        self._turns = turns
        self.calls = 0

    async def stream_chat(self, messages, tools, system=None) -> AsyncIterator[AgentEvent]:
        turn = self._turns[self.calls]
        self.calls += 1
        for event in turn:
            yield event


class LoopingProvider(LLMProvider):
    """Keeps calling tools forever, but with different arguments each time —
    simulates a model doing genuine (if excessive) varied work, to verify the
    round cap fires without tripping the identical-call repeat detector."""

    info = ProviderInfo(name="fake-loop", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self) -> None:
        self.calls = 0

    async def stream_chat(self, messages, tools, system=None) -> AsyncIterator[AgentEvent]:
        self.calls += 1
        tool_call = ToolCall(id=f"call_{self.calls}", name="echo", arguments={"text": f"again-{self.calls}"})
        yield ToolCallEvent(tool_call=tool_call)
        yield Done(stop_reason="tool_use")


class StuckProvider(LLMProvider):
    """Always calls the same tool with the exact same arguments — simulates a
    model stuck making no progress, to verify repeat detection fires fast."""

    info = ProviderInfo(name="fake-stuck", kind="local", requires_api_key=False, default_model="fake")

    def __init__(self) -> None:
        self.calls = 0

    async def stream_chat(self, messages, tools, system=None) -> AsyncIterator[AgentEvent]:
        self.calls += 1
        tool_call = ToolCall(id=f"call_{self.calls}", name="echo", arguments={"text": "again"})
        yield ToolCallEvent(tool_call=tool_call)
        yield Done(stop_reason="tool_use")


@pytest.mark.asyncio
async def test_simple_reply_without_tools():
    provider = FakeProvider([[TextDelta(text="hi there"), Done(stop_reason="end_turn")]])
    agent = Agent(provider=provider, tools=[])

    events = [e async for e in agent.run([], "hello")]

    assert events == [TextDelta(text="hi there"), Done(stop_reason="end_turn")]
    assert provider.calls == 1


@pytest.mark.asyncio
async def test_tool_call_round_trip():
    tool_call = ToolCall(id="call_1", name="echo", arguments={"text": "ping"})
    provider = FakeProvider(
        [
            [ToolCallEvent(tool_call=tool_call), Done(stop_reason="tool_use")],
            [TextDelta(text="done"), Done(stop_reason="end_turn")],
        ]
    )
    agent = Agent(provider=provider, tools=[EchoTool()])

    events = [e async for e in agent.run([], "please echo ping")]

    assert provider.calls == 2
    tool_results = [e for e in events if isinstance(e, ToolResultEvent)]
    assert tool_results == [ToolResultEvent(tool_call_id="call_1", tool_name="echo", result="echo: ping")]
    assert events[-1] == Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_error_stops_the_loop():
    provider = FakeProvider([[Done(stop_reason="error", error="boom")]])
    agent = Agent(provider=provider, tools=[])

    events = [e async for e in agent.run([], "hello")]

    assert events == [Done(stop_reason="error", error="boom")]
    assert provider.calls == 1


@pytest.mark.asyncio
async def test_bash_tool_respects_cwd(tmp_path):
    from xone_agent.tools.bash_tool import BashTool

    marker = tmp_path / "hello_cwd.txt"
    marker.write_text("ok", encoding="utf-8")

    result = await BashTool(cwd=str(tmp_path)).run({"command": "python -c \"import os; print(os.getcwd())\""})
    assert "exit code: 0" in result
    assert str(tmp_path).lower() in result.lower()


@pytest.mark.asyncio
async def test_agent_stops_after_max_tool_rounds_instead_of_looping_forever():
    provider = LoopingProvider()
    agent = Agent(provider=provider, tools=[EchoTool()], max_tool_rounds=5)

    events = [e async for e in agent.run([], "do the thing")]

    assert provider.calls == 5
    assert events[-1].stop_reason == "error"
    assert "5 tool-call rounds" in (events[-1].error or "")


@pytest.mark.asyncio
async def test_agent_stops_fast_on_identical_repeated_tool_calls():
    provider = StuckProvider()
    # A high max_tool_rounds that would never be hit on its own — only the
    # identical-call repeat detector should be what stops this one.
    agent = Agent(provider=provider, tools=[EchoTool()], max_tool_rounds=60)

    events = [e async for e in agent.run([], "do the thing")]

    assert provider.calls == 4
    assert events[-1].stop_reason == "error"
    assert "same arguments" in (events[-1].error or "")
    assert "4 times" in (events[-1].error or "")


@pytest.mark.asyncio
async def test_tool_exception_returns_tool_error_instead_of_crashing():
    class ExplodingTool(Tool):
        name = "explode"
        description = "Always raises."
        parameters = {"type": "object", "properties": {}}

        async def run(self, arguments: dict) -> str:
            raise KeyError("missing_field")

    tool_call = ToolCall(id="call_bad", name="explode", arguments={})
    provider = FakeProvider(
        [
            [ToolCallEvent(tool_call=tool_call), Done(stop_reason="tool_use")],
            [TextDelta(text="recovered"), Done(stop_reason="end_turn")],
        ]
    )
    agent = Agent(provider=provider, tools=[ExplodingTool()])
    events = [e async for e in agent.run([], "try explode")]

    tool_results = [e for e in events if isinstance(e, ToolResultEvent)]
    assert len(tool_results) == 1
    assert "Tool error (explode)" in tool_results[0].result
    assert events[-1] == Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_verification_gate_nudges_after_mutation_until_verified():
    class FakeWriteTool(Tool):
        name = "write_file"
        description = "Writes a file."
        parameters = {"type": "object", "properties": {"path": {"type": "string"}}}

        async def run(self, arguments: dict) -> str:
            return "Wrote file."

    class FakeBashTool(Tool):
        name = "bash"
        description = "Runs a command."
        parameters = {"type": "object", "properties": {"cmd": {"type": "string"}}}

        def __init__(self) -> None:
            self.runs = 0

        async def run(self, arguments: dict) -> str:
            self.runs += 1
            if self.runs == 1:
                return "Exit code: 1\nFAIL"
            return "Exit code: 0\nALL PASSED"

    bash_tool = FakeBashTool()
    provider = FakeProvider(
        [
            # Turn 1: agent writes a file
            [ToolCallEvent(tool_call=ToolCall(id="c1", name="write_file", arguments={"path": "a.py"})), Done(stop_reason="tool_use")],
            # Turn 2: agent tries to finish without verifying -> blocked by Verification Gate!
            [TextDelta(text="Done!"), Done(stop_reason="end_turn")],
            # Turn 3: agent runs bash verification, which fails (Exit code: 1)
            [ToolCallEvent(tool_call=ToolCall(id="c2", name="bash", arguments={"cmd": "pytest"})), Done(stop_reason="tool_use")],
            # Turn 4: agent tries to finish after failed test -> blocked again!
            [TextDelta(text="Still done!"), Done(stop_reason="end_turn")],
            # Turn 5: agent re-runs bash, which passes (Exit code: 0)
            [ToolCallEvent(tool_call=ToolCall(id="c3", name="bash", arguments={"cmd": "pytest"})), Done(stop_reason="tool_use")],
            # Turn 6: now agent can finish cleanly
            [TextDelta(text="Verified and passing."), Done(stop_reason="end_turn")],
        ]
    )
    agent = Agent(provider=provider, tools=[FakeWriteTool(), bash_tool])
    events = [e async for e in agent.run([], "edit and verify")]

    assert provider.calls == 6
    assert bash_tool.runs == 2
    assert events[-1] == Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_verification_gate_caps_nudges_to_avoid_infinite_loop():
    class FakeWriteTool(Tool):
        name = "write_file"
        description = "Writes a file."
        parameters = {"type": "object", "properties": {}}

        async def run(self, arguments: dict) -> str:
            return "Wrote file."

    class FakeBashTool(Tool):
        name = "bash"
        description = "Runs a command."
        parameters = {"type": "object", "properties": {}}

        async def run(self, arguments: dict) -> str:
            return "Exit code: 0"

    provider = FakeProvider(
        [
            [ToolCallEvent(tool_call=ToolCall(id="c1", name="write_file", arguments={})), Done(stop_reason="tool_use")],
            [TextDelta(text="Done 1"), Done(stop_reason="end_turn")],
            [TextDelta(text="Done 2"), Done(stop_reason="end_turn")],
            [TextDelta(text="Done 3"), Done(stop_reason="end_turn")],
        ]
    )
    agent = Agent(provider=provider, tools=[FakeWriteTool(), FakeBashTool()])
    events = [e async for e in agent.run([], "stubborn finish")]

    # 1 write + 2 nudges + 1 final exit = 4 calls max
    assert provider.calls == 4
    assert events[-1].stop_reason == "end_turn"
    assert events[-1].unverified is True
    assert events[-1].verification_warning


@pytest.mark.asyncio
async def test_code_mutation_requires_bash_not_just_read_file():
    class FakeWriteTool(Tool):
        name = "write_file"
        description = "Writes a file."
        parameters = {"type": "object", "properties": {"path": {"type": "string"}}}

        async def run(self, arguments: dict) -> str:
            return "Wrote file."

    class FakeReadTool(Tool):
        name = "read_file"
        description = "Reads a file."
        parameters = {"type": "object", "properties": {"path": {"type": "string"}}}

        async def run(self, arguments: dict) -> str:
            return "print('ok')"

    class FakeBashTool(Tool):
        name = "bash"
        description = "Runs a command."
        parameters = {"type": "object", "properties": {"cmd": {"type": "string"}}}

        async def run(self, arguments: dict) -> str:
            return "Exit code: 0\nPASSED"

    provider = FakeProvider(
        [
            [ToolCallEvent(tool_call=ToolCall(id="c1", name="write_file", arguments={"path": "app.py"})), Done(stop_reason="tool_use")],
            [ToolCallEvent(tool_call=ToolCall(id="c2", name="read_file", arguments={"path": "app.py"})), Done(stop_reason="tool_use")],
            # read_file is NOT enough for .py code -> nudged!
            [TextDelta(text="Read it, looks good."), Done(stop_reason="end_turn")],
            [ToolCallEvent(tool_call=ToolCall(id="c3", name="bash", arguments={"cmd": "pytest"})), Done(stop_reason="tool_use")],
            [TextDelta(text="All tests pass."), Done(stop_reason="end_turn")],
        ]
    )
    agent = Agent(provider=provider, tools=[FakeWriteTool(), FakeReadTool(), FakeBashTool()])
    events = [e async for e in agent.run([], "write app.py")]

    assert provider.calls == 5
    assert events[-1].stop_reason == "end_turn"
    assert events[-1].unverified is False


@pytest.mark.asyncio
async def test_document_mutation_requires_read_document_or_view_image():
    class FakeCreateDocTool(Tool):
        name = "create_document"
        description = "Creates a document."
        parameters = {"type": "object", "properties": {"path": {"type": "string"}}}

        async def run(self, arguments: dict) -> str:
            return "Created report.pdf"

    class FakeReadDocTool(Tool):
        name = "read_document"
        description = "Reads a document."
        parameters = {"type": "object", "properties": {"path": {"type": "string"}}}

        async def run(self, arguments: dict) -> str:
            return "Page 1 content"

    provider = FakeProvider(
        [
            [ToolCallEvent(tool_call=ToolCall(id="c1", name="create_document", arguments={"path": "report.pdf"})), Done(stop_reason="tool_use")],
            [TextDelta(text="Created PDF."), Done(stop_reason="end_turn")],
            [ToolCallEvent(tool_call=ToolCall(id="c2", name="read_document", arguments={"path": "report.pdf"})), Done(stop_reason="tool_use")],
            [TextDelta(text="Verified PDF."), Done(stop_reason="end_turn")],
        ]
    )
    agent = Agent(provider=provider, tools=[FakeCreateDocTool(), FakeReadDocTool()])
    events = [e async for e in agent.run([], "make report.pdf")]

    assert provider.calls == 4
    assert events[-1].stop_reason == "end_turn"
    assert events[-1].unverified is False


@pytest.mark.asyncio
async def test_run_shell_powershell_on_windows(tmp_path):
    import sys
    from xone_agent.tools.bash_tool import run_shell

    if sys.platform != "win32":
        pytest.skip("Windows-only PowerShell check")
    res = await run_shell("(Get-Location).Path", timeout_s=15, cwd=str(tmp_path), shell="powershell")
    assert res["exit_code"] == 0
    assert res["timed_out"] is False
    assert str(tmp_path).lower() in res["stdout"].strip().lower()


@pytest.mark.asyncio
async def test_run_shell_wsl_on_windows(tmp_path):
    import shutil
    import sys
    from xone_agent.tools.bash_tool import run_shell

    if sys.platform != "win32" or shutil.which("wsl.exe") is None:
        pytest.skip("Windows + WSL required")
    res = await run_shell("uname -s && pwd", timeout_s=15, cwd="/tmp", shell="wsl")
    assert res["exit_code"] == 0
    assert res["timed_out"] is False
    assert "Linux" in res["stdout"]
    assert "/tmp" in res["stdout"]
