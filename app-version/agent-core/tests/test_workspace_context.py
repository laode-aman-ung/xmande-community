from __future__ import annotations

import json
import subprocess

import pytest

from xone_agent import workspace_context
from xone_agent.tools.file_tools import LocateExternalContextTool


def test_workspace_context_builder_stack_tree_and_git(tmp_path):
    ws = tmp_path / "my-app"
    ws.mkdir()
    (ws / "package.json").write_text('{"name": "demo-web", "scripts": {"dev": "vite", "test": "vitest"}}', encoding="utf-8")
    (ws / "src").mkdir()
    (ws / "src" / "main.ts").write_text("console.log('hi');", encoding="utf-8")
    (ws / "node_modules").mkdir()
    (ws / "node_modules" / "dep.js").write_text("ignored", encoding="utf-8")

    # Initialize git repo to test Git snapshot.
    subprocess.run(["git", "init"], cwd=str(ws), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=str(ws), check=False)
    subprocess.run(["git", "config", "user.name", "Tester"], cwd=str(ws), check=False)
    subprocess.run(["git", "add", "package.json"], cwd=str(ws), check=False)
    subprocess.run(["git", "commit", "-m", "init"], cwd=str(ws), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)

    block = workspace_context.build_workspace_context_block(str(ws))
    assert "WORKSPACE CONTEXT" in block
    assert "Node/JS/TS (demo-web" in block
    assert "Git branch:" in block
    tree_section = block.split("Workspace structure (top-level):\n", 1)[1]
    assert "src/" in tree_section
    assert "node_modules" not in tree_section


def test_resolve_prompt_mentions_in_workspace_and_parent(tmp_path):
    ws = tmp_path / "proj"
    ws.mkdir()
    (ws / "notes.md").write_text("Important project note", encoding="utf-8")
    (tmp_path / "sibling.txt").write_text("Outside sibling note", encoding="utf-8")

    block, imgs = workspace_context.resolve_prompt_mentions(
        'Check @"notes.md" and @sibling.txt please',
        str(ws),
    )
    assert "Important project note" in block
    assert "Outside sibling note" in block
    assert imgs == []


@pytest.mark.asyncio
async def test_locate_external_context_finds_sibling_project(tmp_path, monkeypatch):
    monkeypatch.setenv("XONE_DATA_DIR", str(tmp_path / "data"))
    ws = tmp_path / "active_ws"
    ws.mkdir()
    sibling = tmp_path / "billing-service"
    sibling.mkdir()
    (sibling / "invoice_schema.sql").write_text("CREATE TABLE invoices (id INT);", encoding="utf-8")

    tool = LocateExternalContextTool(cwd=str(ws))
    res = json.loads(await tool.run({"query": "invoice_schema"}))
    paths = [m["path"] for m in res["matches"]]
    assert any("invoice_schema.sql" in p for p in paths)
