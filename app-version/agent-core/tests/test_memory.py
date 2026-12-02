from __future__ import annotations

import json

import pytest

from xone_agent import memory
from xone_agent.llm.base import Message
from xone_agent.tools.memory_tools import (
    ForgetMemoryTool,
    RecallMemoriesTool,
    RememberFactTool,
    SearchPastConversationsTool,
)


@pytest.fixture(autouse=True)
def _isolated_data_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    yield


def test_global_and_workspace_instruction_files(tmp_path):
    memory.write_global_instructions("Always answer in Indonesian.")
    assert memory.read_global_instructions() == "Always answer in Indonesian."

    # Non-workspace (cwd=None) loads only global instructions.
    global_only = memory.load_instruction_files(None)
    assert len(global_only) == 1
    assert global_only[0][0] == "Global XONE.md"

    # Workspace loads global + workspace XONE.md + .xone/XONE.md + CLAUDE.md.
    ws = tmp_path / "project"
    ws.mkdir()
    (ws / "XONE.md").write_text("Use pytest for Python.", encoding="utf-8")
    (ws / ".xone").mkdir()
    (ws / ".xone" / "XONE.md").write_text("Prefer small diffs.", encoding="utf-8")
    (ws / "CLAUDE.md").write_text("Compat rules.", encoding="utf-8")

    loaded = memory.load_instruction_files(str(ws))
    labels = [label for label, _ in loaded]
    assert labels == [
        "Global XONE.md",
        "Workspace XONE.md",
        "Workspace .xone/XONE.md",
        "Workspace CLAUDE.md",
    ]


def test_topic_memories_global_and_workspace_scopes(tmp_path):
    ws_a = str(tmp_path / "ws_a")
    ws_b = str(tmp_path / "ws_b")

    memory.save_memory("user_language", "User prefers Indonesian", scope="global")
    memory.save_memory("test_cmd", "Run uv run pytest", scope="workspace", cwd=ws_a)

    # Global appears everywhere; workspace A memory only appears in workspace A.
    listed_a = memory.list_memories(scope="all", cwd=ws_a)
    assert {e.topic for e in listed_a} == {"user_language", "test_cmd"}

    listed_b = memory.list_memories(scope="all", cwd=ws_b)
    assert [e.topic for e in listed_b] == ["user_language"]

    block_non_ws = memory.format_memory_prompt_block(None)
    assert "user_language" in block_non_ws
    assert "test_cmd" not in block_non_ws

    block_ws_a = memory.format_memory_prompt_block(ws_a)
    assert "user_language" in block_ws_a
    assert "test_cmd" in block_ws_a

    assert memory.delete_memory("test_cmd", scope="workspace", cwd=ws_a) == 1
    assert memory.list_memories(scope="workspace", cwd=ws_a) == []


def test_cross_thread_sync_and_search(tmp_path):
    ws_a = str(tmp_path / "repo_a")
    ws_b = str(tmp_path / "repo_b")

    memory.sync_thread_snapshot(
        1,
        {
            "id": "t1",
            "title": "Setup PostgreSQL",
            "workspace_path": ws_a,
            "updated_at": 1000.0,
            "history": [
                {"role": "user", "content": "How do we connect to PostgreSQL?"},
                {"role": "assistant", "content": "Use DATABASE_URL on port 5432."},
            ],
        },
    )
    memory.sync_thread_snapshot(
        1,
        {
            "id": "t2",
            "title": "Docker compose",
            "workspace_path": ws_b,
            "updated_at": 2000.0,
            "history": [
                {"role": "user", "content": "Where is PostgreSQL configured?"},
                {"role": "assistant", "content": "In docker-compose.yml"},
            ],
        },
    )

    all_hits = memory.search_past_threads(1, "PostgreSQL", workspace_path=None)
    assert [h["id"] for h in all_hits] == ["t2", "t1"]

    ws_hits = memory.search_past_threads(1, "PostgreSQL", workspace_path=ws_a)
    assert [h["id"] for h in ws_hits] == ["t1"]


def test_compact_history_condenses_long_conversations():
    short = [Message(role="user", content="hi"), Message(role="assistant", content="hello")]
    assert memory.compact_history(short) == short

    long_hist: list[Message] = []
    for i in range(20):
        long_hist.append(Message(role="user", content=f"User question {i} " + ("x" * 200)))
        long_hist.append(Message(role="assistant", content=f"Assistant answer {i} " + ("y" * 200)))

    compacted = memory.compact_history(long_hist)
    assert len(compacted) < len(long_hist)
    assert compacted[0].role == "system"
    assert "[Earlier Conversation Summary" in compacted[0].content


@pytest.mark.asyncio
async def test_memory_tools_end_to_end(tmp_path):
    ws = str(tmp_path / "app")
    remember = RememberFactTool(cwd=ws)
    recall = RecallMemoriesTool(cwd=ws)
    forget = ForgetMemoryTool(cwd=ws)
    search_threads = SearchPastConversationsTool(user_id=1, cwd=ws)

    res1 = json.loads(await remember.run(topic="deploy_target", content="Deploy to Fly.io", scope="workspace"))
    assert res1["topic"] == "deploy_target"

    res2 = json.loads(await recall.run(query="Fly.io"))
    assert len(res2["memories"]) == 1
    assert res2["memories"][0]["topic"] == "deploy_target"

    memory.sync_thread_snapshot(
        1,
        {
            "id": "t-deploy",
            "title": "Fly.io deployment",
            "workspace_path": ws,
            "updated_at": 3000.0,
            "history": [{"role": "user", "content": "Deploy to Fly.io region sin"}],
        },
    )
    res3 = json.loads(await search_threads.run(query="Fly.io", workspace_only=True))
    assert len(res3["threads"]) == 1
    assert res3["threads"][0]["title"] == "Fly.io deployment"

    res4 = json.loads(await forget.run(topic_or_id="deploy_target", scope="workspace"))
    assert res4["removed"] == 1
    res5 = json.loads(await recall.run(query="Fly.io"))
    assert res5["memories"] == []
