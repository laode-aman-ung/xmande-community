from __future__ import annotations

import asyncio
import json

import pytest

from xone_agent import approvals, checkpoints, commands_hooks
from xone_agent.agent import Agent
from xone_agent.llm.base import (
    ApprovalRequestEvent,
    AskQuestionEvent,
    Done,
    FileDiffEvent,
    LLMProvider,
    Message,
    TextDelta,
    ThinkingDelta,
    ToolCall,
    ToolCallEvent,
    ToolProgressEvent,
    UsageEvent,
)
from xone_agent.tools.bash_tool import BashTool
from xone_agent.tools.file_tools import EditFileTool, WriteFileTool
from xone_agent.tools.ui_tools import AskQuestionTool, ShowArtifactTool, UpdateOpenAppTool, UpdateStepsTool


def test_checkpoints_diff_and_revert(tmp_path):
    f = tmp_path / "hello.txt"
    f.write_text("line1\nline2\n", encoding="utf-8")

    cp = checkpoints.create_checkpoint("t-1")
    checkpoints.snapshot_before_write(cp.checkpoint_id, f)
    f.write_text("line1\nline2_edited\n", encoding="utf-8")
    diff = checkpoints.compute_diff(cp.checkpoint_id, f, "line1\nline2_edited\n")
    assert "-line2" in diff
    assert "+line2_edited" in diff

    reverted = checkpoints.revert_checkpoint(cp.checkpoint_id)
    assert str(f.resolve()) in reverted
    assert f.read_text(encoding="utf-8") == "line1\nline2\n"


def test_slash_commands_and_expansion(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    cmd_dir = tmp_path / ".xone" / "commands"
    cmd_dir.mkdir(parents=True)
    (cmd_dir / "deploy.md").write_text("# Deploy app\nRun tests then deploy.", encoding="utf-8")

    cmds = commands_hooks.list_slash_commands(str(tmp_path))
    names = {c["name"] for c in cmds}
    assert {"/compact", "/plan", "/review", "/clear", "/deploy"}.issubset(names)

    expanded, flags = commands_hooks.expand_slash_command("/plan check auth", str(tmp_path))
    assert flags.get("force_plan") is True
    assert "check auth" in expanded

    expanded_custom, _ = commands_hooks.expand_slash_command("/deploy prod", str(tmp_path))
    assert "Run tests then deploy." in expanded_custom
    assert "prod" in expanded_custom


class _MockParityProvider(LLMProvider):
    def __init__(self, calls: list[ToolCall]) -> None:
        self._calls = calls
        self._turn = 0

    async def stream_chat(self, messages: list[Message], tools, system=None):
        self._turn += 1
        if self._turn == 1:
            yield ThinkingDelta(text="Let me think carefully.")
            for c in self._calls:
                yield ToolCallEvent(tool_call=c)
            yield UsageEvent(input_tokens=10, output_tokens=5)
            yield Done(stop_reason="tool_use")
        else:
            yield TextDelta(text="All done.")
            yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_manual_approval_gating_and_file_diff_event(tmp_path):
    cp = checkpoints.create_checkpoint("t-apr")
    provider = _MockParityProvider([ToolCall(id="c1", name="write_file", arguments={"path": "a.txt", "content": "hi"})])
    agent = Agent(
        provider=provider,
        tools=[WriteFileTool(cwd=str(tmp_path), checkpoint_id=cp.checkpoint_id)],
        cwd=str(tmp_path),
        approval_mode="manual",
        session_key="u1:t-apr",
        checkpoint_id=cp.checkpoint_id,
    )

    events = []
    async for ev in agent.run([], "Write a.txt"):
        events.append(ev)
        if isinstance(ev, ApprovalRequestEvent):
            approvals.resolve_approval(
                ev.approval_id, approved=True, always=True, session_key="u1:t-apr", tool_name=ev.tool_name
            )

    assert any(isinstance(e, ThinkingDelta) for e in events)
    assert any(isinstance(e, ApprovalRequestEvent) for e in events)
    assert any(isinstance(e, FileDiffEvent) for e in events)
    assert any(isinstance(e, UsageEvent) for e in events)
    assert approvals.is_tool_allowed_in_session("u1:t-apr", "write_file") is True


@pytest.mark.asyncio
async def test_ask_question_and_streaming_bash(tmp_path):
    provider = _MockParityProvider(
        [
            ToolCall(
                id="q1",
                name="ask_question",
                arguments={"questions": [{"question": "Framework?", "options": ["FastAPI", "Flask"]}]},
            ),
            ToolCall(id="b1", name="bash", arguments={"command": 'python -c "print(\'streamed_line\')"'}),
        ]
    )
    agent = Agent(provider=provider, tools=[AskQuestionTool(), BashTool(cwd=str(tmp_path))], cwd=str(tmp_path))

    events = []
    async for ev in agent.run([], "Ask and run"):
        events.append(ev)
        if isinstance(ev, AskQuestionEvent):
            approvals.resolve_question(ev.question_id, {"Framework?": ["FastAPI"]})

    assert any(isinstance(e, AskQuestionEvent) for e in events)
    assert any(isinstance(e, ToolProgressEvent) and "streamed_line" in e.chunk for e in events)


@pytest.mark.asyncio
async def test_update_steps_and_versioned_artifact():
    steps_tool = UpdateStepsTool()
    res_s = await steps_tool.run({"steps": [{"title": "Step 1", "status": "done"}]})
    assert "1 step(s)" in res_s

    art = ShowArtifactTool()
    res_a = await art.run({"title": "Chart", "kind": "html", "content": "<p>v2</p>", "artifact_id": "chart-1"})
    assert "Chart" in res_a

    upd = UpdateOpenAppTool()
    res_u = await upd.run({"content": "# Tidied", "app": "markdown"})
    assert "markdown" in res_u
