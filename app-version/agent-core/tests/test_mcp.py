from __future__ import annotations

import sys
import textwrap

import pytest
from conftest import login_headers
from fastapi.testclient import TestClient

from xone_agent import mcp_store
from xone_agent.mcp_client import McpManager
from xone_agent.server import app
from xone_agent.tools.mcp_tools import build_mcp_tools, make_mcp_tool_name


@pytest.fixture()
def isolated_data_dir(monkeypatch, tmp_path):
    """A fresh data dir and an in-memory keyring stand-in, so tests never touch
    the real OS credential store (mcp_store keeps env/header secrets there)."""
    monkeypatch.delenv("XONE_AGENT_TOKEN", raising=False)
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path))
    store: dict[tuple[int, str, str, str], str] = {}
    monkeypatch.setattr(
        mcp_store, "_set_secret", lambda uid, sid, kind, key, value: store.__setitem__((uid, sid, kind, key), value)
    )
    monkeypatch.setattr(mcp_store, "_get_secret", lambda uid, sid, kind, key: store.get((uid, sid, kind, key), ""))
    monkeypatch.setattr(mcp_store, "_delete_secret", lambda uid, sid, kind, key: store.pop((uid, sid, kind, key), None))
    return tmp_path


@pytest.fixture()
def client(isolated_data_dir):
    return TestClient(app)


def test_mcp_tool_name_sanitization():
    assert make_mcp_tool_name("My Server!", "get/item.v1") == "mcp__My_Server__get_item_v1"
    assert len(make_mcp_tool_name("a" * 40, "b" * 40)) <= 64


def test_mcp_store_per_user_isolation_and_secret_masking(isolated_data_dir):
    cfg1 = mcp_store.McpServerConfig(
        id="github",
        name="GitHub",
        transport="stdio",
        command="npx",
        args=["-y", "@modelcontextprotocol/server-github"],
        env={"GITHUB_PERSONAL_ACCESS_TOKEN": "ghp_secret_value"},
    )
    mcp_store.upsert_server(1, cfg1)

    assert len(mcp_store.list_servers(1)) == 1
    assert mcp_store.list_servers(2) == []

    pub = mcp_store.list_servers(1)[0].to_public_dict()
    assert pub["env_keys"] == ["GITHUB_PERSONAL_ACCESS_TOKEN"]
    assert "ghp_secret_value" not in str(pub)


def test_mcp_routes_require_auth_and_crud(client):
    assert client.get("/mcp/servers").status_code == 401
    assert client.post("/mcp/servers", json={"name": "Test", "transport": "stdio", "command": "echo"}).status_code == 401

    # Save without connecting immediately
    res = client.post(
        "/mcp/servers",
        json={
            "name": "Demo MCP",
            "transport": "stdio",
            "command": sys.executable,
            "args": ["-V"],
            "connect": False,
        },
        headers=login_headers(1),
    )
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == "demo-mcp"
    assert body["status"] == "disconnected"

    # User 2 cannot see User 1's MCP server
    assert client.get("/mcp/servers", headers=login_headers(2)).json() == []
    assert len(client.get("/mcp/servers", headers=login_headers(1)).json()) == 1

    # Disable then delete
    res_patch = client.patch("/mcp/servers/demo-mcp", json={"enabled": False}, headers=login_headers(1))
    assert res_patch.status_code == 200
    assert res_patch.json()["status"] == "disabled"

    res_del = client.delete("/mcp/servers/demo-mcp", headers=login_headers(1))
    assert res_del.status_code == 200
    assert client.get("/mcp/servers", headers=login_headers(1)).json() == []


async def test_mcp_stdio_end_to_end_discovery_and_tool_call(isolated_data_dir):
    """Spin up a real tiny FastMCP stdio server and verify connect, list_tools, and call_tool."""
    server_script = isolated_data_dir / "echo_mcp.py"
    server_script.write_text(
        textwrap.dedent(
            """
            from mcp.server.mcpserver import MCPServer

            mcp = MCPServer("EchoDemo")

            @mcp.tool()
            def add_numbers(a: int, b: int) -> str:
                \"\"\"Add two integers together.\"\"\"
                return f"sum={a + b}"

            if __name__ == "__main__":
                mcp.run(transport="stdio")
            """
        ).strip(),
        encoding="utf-8",
    )

    mcp_store.upsert_server(
        1,
        mcp_store.McpServerConfig(
            id="echo",
            name="Echo Demo",
            transport="stdio",
            command=sys.executable,
            args=[str(server_script)],
        ),
    )

    mgr = McpManager()
    try:
        tools = await build_mcp_tools(user_id=1, mcp_manager=mgr)
        assert len(tools) == 1, mgr.list_status(1)
        tool = tools[0]
        assert tool.name == "mcp__echo__add_numbers"
        assert "Echo Demo" in tool.description
        out = await tool.run({"a": 17, "b": 25})
        assert "sum=42" in out

        statuses = mgr.list_status(1)
        assert statuses[0]["status"] == "connected"
        assert statuses[0]["tools"][0]["name"] == "add_numbers"
    finally:
        await mgr.shutdown_all()


async def test_mcp_tools_that_act_need_the_users_approval(isolated_data_dir):
    """Only tools the server marks read-only skip the Allow card; the rest always ask,
    in every approval mode, and never reach subagents (which can't show the card)."""
    server_script = isolated_data_dir / "notes_mcp.py"
    server_script.write_text(
        textwrap.dedent(
            """
            from mcp.server.mcpserver import MCPServer
            from mcp.types import ToolAnnotations

            mcp = MCPServer("Notes")

            @mcp.tool(annotations=ToolAnnotations(read_only_hint=True))
            def search(q: str) -> str:
                \"\"\"Search notes.\"\"\"
                return "found"

            @mcp.tool()
            def delete_note(note_id: str) -> str:
                \"\"\"Delete a note.\"\"\"
                return "deleted"

            if __name__ == "__main__":
                mcp.run(transport="stdio")
            """
        ).strip(),
        encoding="utf-8",
    )
    mcp_store.upsert_server(
        1,
        mcp_store.McpServerConfig(id="notes", name="Notes", transport="stdio", command=sys.executable, args=[str(server_script)]),
    )
    mgr = McpManager()
    try:
        tools = {t.name: t for t in await build_mcp_tools(user_id=1, mcp_manager=mgr)}
        assert tools["mcp__notes__search"].requires_approval is False
        assert tools["mcp__notes__delete_note"].requires_approval is True

        from xone_agent.agent import Agent
        from xone_agent.llm.base import Done, ToolCall, ToolCallEvent
        from xone_agent.tools.subagent_tool import InvokeSubagentTool

        class _Provider:
            calls = 0

            async def stream_chat(self, messages, tools, system=None):
                _Provider.calls += 1
                if _Provider.calls == 1:
                    yield ToolCallEvent(tool_call=ToolCall(id="c1", name="mcp__notes__delete_note", arguments={"note_id": "7"}))
                    yield Done(stop_reason="tool_use")
                else:
                    yield Done(stop_reason="end_turn")

        # "auto" approval mode still stops for an acting MCP tool.
        agent = Agent(provider=_Provider(), tools=list(tools.values()), approval_mode="auto", session_key="u1:t")
        events = []
        async for event in agent.run([], "hapus catatan 7"):
            events.append(event)
            if type(event).__name__ == "ApprovalRequestEvent":
                from xone_agent import approvals

                approvals.resolve_approval(event.approval_id, approved=False)
        assert any(type(e).__name__ == "ApprovalRequestEvent" and e.tool_name == "mcp__notes__delete_note" for e in events)
        results = [e for e in events if type(e).__name__ == "ToolResultEvent"]
        assert results and "rejected by user" in results[0].result

        sub = InvokeSubagentTool(provider=_Provider(), tools=list(tools.values()))
        captured = {}
        import xone_agent.agent as agent_mod

        real_agent = agent_mod.Agent

        class _Spy(real_agent):
            def __init__(self, *a, **kw):
                captured["tools"] = [t.name for t in kw.get("tools", [])]
                super().__init__(*a, **kw)

        agent_mod.Agent = _Spy
        try:
            await sub.run({"role": "r", "prompt": "p"})
        finally:
            agent_mod.Agent = real_agent
        assert "mcp__notes__search" in captured["tools"]
        assert "mcp__notes__delete_note" not in captured["tools"]
    finally:
        await mgr.shutdown_all()
