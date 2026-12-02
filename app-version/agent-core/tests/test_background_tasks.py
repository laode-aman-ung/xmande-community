from __future__ import annotations

import asyncio
import json
import sys

import pytest

from xone_agent.agent import Agent
from xone_agent.llm.base import BackgroundTaskEvent, Done, LLMProvider, Message, TextDelta, ToolCall, ToolCallEvent
from xone_agent.tools.background_task_tools import (
    CancelBackgroundTaskTool,
    ListBackgroundTasksTool,
    WaitBackgroundTasksTool,
)
from xone_agent.tools.bash_tool import BashTool
from xone_agent.tools.subagent_tool import InvokeSubagentTool


@pytest.mark.asyncio
async def test_background_bash_output_is_visible_while_still_running(tmp_path):
    bash = BashTool(cwd=str(tmp_path), session_key="s-live")
    list_t = ListBackgroundTasksTool(session_key="s-live")

    script_path = tmp_path / "progress.py"
    script_path.write_text(
        "import time\n"
        "print('step 1 of 3', flush=True)\n"
        "time.sleep(0.3)\n"
        "print('step 2 of 3', flush=True)\n"
        "time.sleep(0.3)\n"
        "print('step 3 of 3', flush=True)\n",
        encoding="utf-8",
    )
    started = json.loads(
        await bash.run(
            {"command": f'"{sys.executable}" "{script_path}"', "background": True, "timeout_s": 10}
        )
    )
    task_id = started["task_id"]

    # Poll until the first line has actually printed — well before the process exits — and
    # confirm a progress check sees it without the task having finished yet.
    for _ in range(50):
        listed = json.loads(await list_t.run({"include_completed": True}))
        task = next(t for t in listed["tasks"] if t["task_id"] == task_id)
        if "step 1 of 3" in task["output"]:
            break
        await asyncio.sleep(0.05)
    else:
        pytest.fail("background task output never appeared before completion")

    assert task["status"] == "running"
    assert "step 3 of 3" not in task["output"]


@pytest.mark.asyncio
async def test_background_bash_wait_and_failure(tmp_path):
    bash = BashTool(cwd=str(tmp_path), session_key="s1")
    wait = WaitBackgroundTasksTool()
    list_t = ListBackgroundTasksTool(session_key="s1")

    r_ok = json.loads(
        await bash.run({"command": f'"{sys.executable}" -c "print(\'bg_ok\')"', "background": True})
    )
    r_fail = json.loads(
        await bash.run({"command": f'"{sys.executable}" -c "import sys; sys.exit(3)"', "background": True})
    )
    assert r_ok["status"] == "running"

    waited = json.loads(await wait.run({"task_ids": [r_ok["task_id"], r_fail["task_id"]], "wait_all": True}))
    by_id = {t["task_id"]: t for t in waited["tasks"]}
    assert by_id[r_ok["task_id"]]["status"] == "completed"
    assert "bg_ok" in by_id[r_ok["task_id"]]["output"]
    assert by_id[r_fail["task_id"]]["status"] == "failed"
    assert by_id[r_fail["task_id"]]["exit_code"] == 3

    listed = json.loads(await list_t.run({}))
    assert len(listed["tasks"]) >= 2


@pytest.mark.asyncio
async def test_cancel_background_task(tmp_path):
    bash = BashTool(cwd=str(tmp_path), session_key="s-cancel")
    cancel = CancelBackgroundTaskTool()
    started = json.loads(
        await bash.run({"command": f'"{sys.executable}" -c "import time; time.sleep(10)"', "background": True})
    )
    await asyncio.sleep(0.1)
    res = json.loads(await cancel.run({"task_id": started["task_id"]}))
    assert res["cancelled"] is True


class _FakeBgSubagentProvider(LLMProvider):
    async def stream_chat(self, messages: list[Message], tools, system=None):
        yield TextDelta(text="Subagent background report.")
        yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_background_subagent_and_auto_notification(tmp_path):
    sub = InvokeSubagentTool(provider=_FakeBgSubagentProvider(), tools=[], session_key="s-sub")
    wait = WaitBackgroundTasksTool()

    started = json.loads(await sub.run({"role": "Auditor", "prompt": "Audit code", "background": True}))
    assert started["kind"] == "subagent"

    waited = json.loads(await wait.run({"task_ids": [started["task_id"]]}))
    assert waited["tasks"][0]["status"] == "completed"
    assert "Subagent background report." in waited["tasks"][0]["output"]


class _AutoNotifyProvider(LLMProvider):
    def __init__(self) -> None:
        self.turn = 0
        self.last_messages: list[Message] = []

    async def stream_chat(self, messages: list[Message], tools, system=None):
        self.turn += 1
        self.last_messages = list(messages)
        if self.turn == 1:
            yield ToolCallEvent(
                tool_call=ToolCall(
                    id="c1",
                    name="bash",
                    arguments={"command": f'"{sys.executable}" -c "print(\'auto_result\')"', "background": True},
                )
            )
            yield Done(stop_reason="tool_use")
        elif self.turn == 2:
            await asyncio.sleep(0.35)
            yield TextDelta(text="Waiting on task.")
            yield Done(stop_reason="end_turn")
        else:
            yield TextDelta(text="Handled background notification.")
            yield Done(stop_reason="end_turn")


@pytest.mark.asyncio
async def test_agent_loop_auto_notifies_completed_background_task(tmp_path):
    provider = _AutoNotifyProvider()
    agent = Agent(
        provider=provider,
        tools=[BashTool(cwd=str(tmp_path), session_key="s-auto")],
        session_key="s-auto",
    )
    events = [ev async for ev in agent.run([], "Start bg job")]
    assert any(isinstance(e, BackgroundTaskEvent) and e.status == "completed" for e in events)
    assert any(
        m.role == "user" and "[Background Task Notification]" in m.content and "auto_result" in m.content
        for m in provider.last_messages
    )
