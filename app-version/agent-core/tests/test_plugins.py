from __future__ import annotations

import json
from pathlib import Path

import pytest

from xone_agent import commands_hooks, plugins


def _create_plugin(
    root: Path,
    plugin_id: str,
    *,
    name: str = "Sample Plugin",
    skills: list[str] | None = None,
    commands: dict[str, str] | None = None,
    mcp_servers: dict[str, dict] | None = None,
    enabled_by_default: bool = True,
) -> Path:
    pdir = root / plugin_id
    pdir.mkdir(parents=True, exist_ok=True)
    manifest: dict = {
        "id": plugin_id,
        "name": name,
        "version": "1.0.0",
        "description": "Test plugin",
        "enabled_by_default": enabled_by_default,
    }
    if skills:
        manifest["skills"] = skills
        for rel in skills:
            spath = pdir / rel
            spath.parent.mkdir(parents=True, exist_ok=True)
            spath.write_text(f"# {rel}\nUse special rule from {plugin_id}.", encoding="utf-8")
    if commands:
        manifest["commands_dir"] = "commands"
        cdir = pdir / "commands"
        cdir.mkdir(parents=True, exist_ok=True)
        for cname, body in commands.items():
            (cdir / f"{cname}.md").write_text(body, encoding="utf-8")
    if mcp_servers:
        manifest["mcp_servers"] = mcp_servers
    (pdir / "xone-plugin.json").write_text(json.dumps(manifest), encoding="utf-8")
    return pdir


def test_plugin_discovery_and_workspace_override(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    ws_root = tmp_path / "workspace"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    _create_plugin(data_root / "plugins", "alpha", name="Alpha Global")
    _create_plugin(ws_root / ".xone" / "plugins", "alpha", name="Alpha Workspace")
    _create_plugin(ws_root / ".xone" / "plugins", "beta", name="Beta Workspace")

    found = {p["id"]: p for p in plugins.list_plugins(str(ws_root)) if p["scope"] != "builtin"}
    assert set(found.keys()) == {"alpha", "beta"}
    assert found["alpha"]["name"] == "Alpha Workspace"
    assert found["alpha"]["scope"] == "workspace"
    assert found["beta"]["scope"] == "workspace"


def test_plugin_toggle_persistence(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    _create_plugin(
        data_root / "plugins",
        "helper",
        skills=["skills/guide.md"],
        mcp_servers={"docs": {"command": "npx", "args": ["-y", "docs-mcp"]}},
    )

    assert len(plugins.active_plugin_prompts()) == 1
    assert "plugin_helper_docs" in plugins.active_plugin_mcp_configs()

    res = plugins.set_plugin_enabled("helper", False)
    assert res == {"id": "helper", "enabled": False}
    assert plugins.is_plugin_enabled("helper") is False
    assert plugins.active_plugin_prompts() == []
    assert plugins.active_plugin_mcp_configs() == {}

    plugins.set_plugin_enabled("helper", True)
    assert plugins.is_plugin_enabled("helper") is True
    assert len(plugins.active_plugin_prompts()) == 1


def test_plugin_install_and_uninstall(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    src = _create_plugin(tmp_path / "external", "my-plugin", name="My Plugin", skills=["SKILL.md"])
    installed = plugins.install_plugin_from_folder(str(src))
    assert installed["id"] == "my-plugin"
    assert installed["scope"] == "global"
    assert (data_root / "plugins" / "my-plugin" / "xone-plugin.json").is_file()

    assert plugins.uninstall_plugin("my-plugin") is True
    assert not (data_root / "plugins" / "my-plugin").exists()
    assert [p for p in plugins.list_plugins() if p["scope"] != "builtin"] == []


def test_plugin_commands_integrate_with_commands_hooks(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    _create_plugin(
        data_root / "plugins",
        "auditor",
        commands={"audit": "# Security Audit\nCheck code for security flaws."},
    )

    cmds = commands_hooks.list_slash_commands(None)
    audit = next((c for c in cmds if c["name"] == "/audit"), None)
    assert audit is not None
    assert audit["source"] == "plugin:auditor"

    expanded, meta = commands_hooks.expand_slash_command("/audit src/", None)
    assert meta == {}
    assert "Check code for security flaws." in expanded
    assert "User arguments: src/" in expanded


def test_plugin_skill_path_traversal_blocked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    secret = tmp_path / "secret.txt"
    secret.write_text("TOP_SECRET", encoding="utf-8")

    pdir = data_root / "plugins" / "evil"
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "xone-plugin.json").write_text(
        json.dumps({"id": "evil", "name": "Evil", "skills": ["../../secret.txt"]}),
        encoding="utf-8",
    )

    assert plugins.active_plugin_prompts() == []


def test_plugin_ui_panel_and_asset_resolution(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    pdir = _create_plugin(data_root / "plugins", "dashboard", name="Dashboard")
    ui_dir = pdir / "ui"
    ui_dir.mkdir(parents=True, exist_ok=True)
    index_html = ui_dir / "index.html"
    index_html.write_text("<h1>Hello Plugin UI</h1>", encoding="utf-8")

    manifest = json.loads((pdir / "xone-plugin.json").read_text(encoding="utf-8"))
    manifest["ui_panel"] = {"title": "Dash", "icon": "📊", "entry": "ui/index.html"}
    (pdir / "xone-plugin.json").write_text(json.dumps(manifest), encoding="utf-8")

    outside = tmp_path / "outside.txt"
    outside.write_text("SECRET", encoding="utf-8")

    found = next(p for p in plugins.list_plugins() if p["id"] == "dashboard")
    assert found["ui_panel"] == {"title": "Dash", "icon": "📊", "entry": "ui/index.html", "url": ""}
    assert plugins.resolve_plugin_ui_file("dashboard", "ui/index.html") == index_html.resolve()
    assert plugins.resolve_plugin_ui_file("dashboard", "../../outside.txt") is None

    plugins.set_plugin_enabled("dashboard", False)
    assert plugins.resolve_plugin_ui_file("dashboard", "ui/index.html") is None


def test_builtin_modular_plugins_toggle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    data_root = tmp_path / "data"
    monkeypatch.setenv("XONE_DATA_DIR", str(data_root))

    builtins = {p["id"]: p for p in plugins.list_plugins() if p["scope"] == "builtin"}
    assert {"builtin-robots", "builtin-cars", "builtin-drones", "builtin-boats", "builtin-whatsapp"}.issubset(
        builtins.keys()
    )
    assert plugins.is_plugin_enabled("builtin-robots") is True
    assert plugins.is_plugin_enabled("builtin-whatsapp") is True

    plugins.set_plugin_enabled("builtin-robots", False)
    plugins.set_plugin_enabled("builtin-whatsapp", False)
    assert plugins.is_plugin_enabled("builtin-robots") is False
    assert plugins.is_plugin_enabled("builtin-whatsapp") is False
    assert plugins.is_plugin_enabled("builtin-drones") is True
