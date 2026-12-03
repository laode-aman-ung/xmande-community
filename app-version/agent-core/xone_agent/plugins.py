from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Any

from xone_agent.paths import data_dir

_MANIFEST_FILENAME = "xone-plugin.json"
_STATE_FILENAME = "plugins_state.json"
_PLUGIN_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

_BUILTIN_PLUGINS: list[dict[str, Any]] = [
    {
        "id": "builtin-robots",
        "name": "Robots",
        "version": "1.0.0",
        "description": "Control and inspect connected robots.",
        "author": "XMANDE",
        "enabled_by_default": True,
    },
    {
        "id": "builtin-cars",
        "name": "Connected Cars",
        "version": "1.0.0",
        "description": "Inspect and control connected vehicles.",
        "author": "XMANDE",
        "enabled_by_default": True,
    },
    {
        "id": "builtin-drones",
        "name": "Drones",
        "version": "1.0.0",
        "description": "Flight status, takeoff, and landing controls for drones.",
        "author": "XMANDE",
        "enabled_by_default": True,
    },
    {
        "id": "builtin-boats",
        "name": "Boats & Marine",
        "version": "1.0.0",
        "description": "Control and monitor marine vessels.",
        "author": "XMANDE",
        "enabled_by_default": True,
    },
    {
        "id": "builtin-whatsapp",
        "name": "WhatsApp Business",
        "version": "1.0.0",
        "description": "Send and read WhatsApp Business messages (Meta Cloud API).",
        "author": "XMANDE",
        "enabled_by_default": True,
    },
]


def _state_path() -> Path:
    return data_dir() / _STATE_FILENAME


def _load_state() -> dict[str, dict[str, Any]]:
    path = _state_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _save_state(state: dict[str, dict[str, Any]]) -> None:
    path = _state_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2), encoding="utf-8")


def _plugin_roots(cwd: str | None = None) -> list[tuple[str, Path]]:
    roots: list[tuple[str, Path]] = [("global", data_dir() / "plugins")]
    if cwd:
        roots.append(("workspace", Path(cwd) / ".xone" / "plugins"))
    return roots


def _safe_child(base: Path, rel: str) -> Path | None:
    try:
        base_resolved = base.resolve()
        target = (base_resolved / rel).resolve()
        target.relative_to(base_resolved)
        return target
    except Exception:
        return None


def _parse_manifest(
    plugin_dir: Path,
    scope: str,
    state: dict[str, dict[str, Any]],
) -> dict[str, Any] | None:
    manifest_path = plugin_dir / _MANIFEST_FILENAME
    if not manifest_path.is_file():
        return None
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None

    plugin_id = str(raw.get("id") or plugin_dir.name).strip()
    if not plugin_id:
        return None

    default_enabled = bool(raw.get("enabled_by_default", True))
    entry_state = state.get(plugin_id, {})
    enabled = bool(entry_state.get("enabled", default_enabled))

    skills_raw = raw.get("skills")
    skills = [str(s) for s in skills_raw] if isinstance(skills_raw, list) else []

    commands_dir = raw.get("commands_dir")
    commands_dir_str = str(commands_dir) if isinstance(commands_dir, str) and commands_dir.strip() else None

    mcp_raw = raw.get("mcp_servers")
    mcp_servers = (
        {str(k): v for k, v in mcp_raw.items() if isinstance(v, dict)}
        if isinstance(mcp_raw, dict)
        else {}
    )

    ui_raw = raw.get("ui_panel")
    ui_panel: dict[str, str] | None = None
    if isinstance(ui_raw, dict):
        entry = str(ui_raw.get("entry") or "").strip()
        url = str(ui_raw.get("url") or "").strip()
        if entry or url:
            ui_panel = {
                "title": str(ui_raw.get("title") or raw.get("name") or plugin_id),
                "icon": str(ui_raw.get("icon") or "🧩"),
                "entry": entry,
                "url": url,
            }

    return {
        "id": plugin_id,
        "name": str(raw.get("name") or plugin_id),
        "version": str(raw.get("version") or "0.1.0"),
        "description": str(raw.get("description") or ""),
        "author": str(raw.get("author") or ""),
        "scope": scope,
        "path": str(plugin_dir),
        "enabled": enabled,
        "skills": skills,
        "commands_dir": commands_dir_str,
        "mcp_servers": mcp_servers,
        "ui_panel": ui_panel,
    }


def list_plugins(cwd: str | None = None) -> list[dict[str, Any]]:
    state = _load_state()
    by_id: dict[str, dict[str, Any]] = {}
    for bp in _BUILTIN_PLUGINS:
        pid = bp["id"]
        entry_state = state.get(pid, {})
        by_id[pid] = {
            "id": pid,
            "name": bp["name"],
            "version": bp["version"],
            "description": bp["description"],
            "author": bp["author"],
            "scope": "builtin",
            "path": "",
            "enabled": bool(entry_state.get("enabled", bp.get("enabled_by_default", True))),
            "skills": [],
            "commands_dir": None,
            "mcp_servers": {},
            "ui_panel": None,
        }
    for scope, root in _plugin_roots(cwd):
        if not root.is_dir():
            continue
        for entry in sorted(root.iterdir(), key=lambda p: p.name.lower()):
            if not entry.is_dir():
                continue
            parsed = _parse_manifest(entry, scope, state)
            if parsed is not None:
                by_id[parsed["id"]] = parsed
    return list(by_id.values())


def is_plugin_enabled(plugin_id: str, cwd: str | None = None) -> bool:
    for p in list_plugins(cwd):
        if p["id"] == plugin_id:
            return bool(p.get("enabled"))
    return False


def resolve_plugin_ui_file(plugin_id: str, file_path: str, cwd: str | None = None) -> Path | None:
    for p in list_plugins(cwd):
        if p["id"] != plugin_id:
            continue
        if not p.get("enabled") or not p.get("path"):
            return None
        target = _safe_child(Path(p["path"]), file_path.lstrip("/"))
        if target and target.is_file():
            return target
        return None
    return None


def set_plugin_enabled(plugin_id: str, enabled: bool) -> dict[str, Any]:
    state = _load_state()
    entry = state.get(plugin_id, {})
    entry["enabled"] = bool(enabled)
    state[plugin_id] = entry
    _save_state(state)
    return {"id": plugin_id, "enabled": bool(enabled)}


def install_plugin_from_folder(source_path: str) -> dict[str, Any]:
    src = Path(source_path).expanduser().resolve()
    if not src.is_dir():
        raise ValueError(f"Plugin folder not found: {source_path}")
    manifest_file = src / _MANIFEST_FILENAME
    if not manifest_file.is_file():
        raise ValueError(f"Missing {_MANIFEST_FILENAME} in {source_path}")

    try:
        raw = json.loads(manifest_file.read_text(encoding="utf-8"))
    except Exception as exc:
        raise ValueError(f"Invalid {_MANIFEST_FILENAME}: {exc}") from exc
    if not isinstance(raw, dict):
        raise ValueError(f"{_MANIFEST_FILENAME} must be a JSON object")

    plugin_id = str(raw.get("id") or src.name).strip().lower()
    if not _PLUGIN_ID_RE.match(plugin_id):
        raise ValueError(
            f"Invalid plugin id '{plugin_id}'. Use lowercase letters, digits, '-' or '_'."
        )

    dest = data_dir() / "plugins" / plugin_id
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        shutil.rmtree(dest)
    shutil.copytree(src, dest)

    state = _load_state()
    if plugin_id not in state:
        state[plugin_id] = {"enabled": bool(raw.get("enabled_by_default", True))}
        _save_state(state)

    parsed = _parse_manifest(dest, "global", state)
    if parsed is None:
        raise ValueError("Failed to parse installed plugin manifest")
    return parsed


def uninstall_plugin(plugin_id: str) -> bool:
    if not _PLUGIN_ID_RE.match(plugin_id):
        raise ValueError(f"Invalid plugin id: {plugin_id}")
    plugins_root = (data_dir() / "plugins").resolve()
    target = (plugins_root / plugin_id).resolve()
    removed = False
    try:
        target.relative_to(plugins_root)
    except ValueError:
        return False

    if target.is_dir():
        shutil.rmtree(target)
        removed = True

    state = _load_state()
    if plugin_id in state:
        del state[plugin_id]
        _save_state(state)
    return removed


def active_plugin_prompts(cwd: str | None = None) -> list[dict[str, str]]:
    prompts: list[dict[str, str]] = []
    for plugin in list_plugins(cwd):
        if not plugin.get("enabled"):
            continue
        base = Path(plugin["path"])
        for rel in plugin.get("skills", []):
            target = _safe_child(base, rel)
            if target and target.is_file():
                try:
                    content = target.read_text(encoding="utf-8").strip()
                except Exception:
                    continue
                if content:
                    prompts.append(
                        {
                            "plugin_id": plugin["id"],
                            "plugin_name": plugin["name"],
                            "skill": rel,
                            "content": content,
                        }
                    )
    return prompts


def active_plugin_commands(cwd: str | None = None) -> list[dict[str, str]]:
    commands: list[dict[str, str]] = []
    for plugin in list_plugins(cwd):
        if not plugin.get("enabled"):
            continue
        cmd_rel = plugin.get("commands_dir")
        if not cmd_rel:
            continue
        cmd_dir = _safe_child(Path(plugin["path"]), cmd_rel)
        if not cmd_dir or not cmd_dir.is_dir():
            continue
        for md in sorted(cmd_dir.glob("*.md"), key=lambda p: p.name.lower()):
            try:
                content = md.read_text(encoding="utf-8")
            except Exception:
                continue
            desc = ""
            for line in content.splitlines():
                stripped = line.strip()
                if stripped and not stripped.startswith("#"):
                    desc = stripped[:120]
                    break
            commands.append(
                {
                    "name": f"/{md.stem}",
                    "description": desc or f"Plugin command ({plugin['name']})",
                    "source": f"plugin:{plugin['id']}",
                    "path": str(md),
                }
            )
    return commands


def active_plugin_mcp_configs(cwd: str | None = None) -> dict[str, dict[str, Any]]:
    configs: dict[str, dict[str, Any]] = {}
    for plugin in list_plugins(cwd):
        if not plugin.get("enabled"):
            continue
        for srv_name, cfg in plugin.get("mcp_servers", {}).items():
            key = f"plugin_{plugin['id']}_{srv_name}"
            configs[key] = dict(cfg)
    return configs
