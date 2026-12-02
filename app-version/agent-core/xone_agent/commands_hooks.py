"""Custom Slash Commands (.xone/commands, .claude/commands) & Lifecycle Hooks."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from typing import Any

from .paths import data_dir

BUILTIN_COMMANDS: list[dict[str, str]] = [
    {"name": "/compact", "description": "Compact conversation history to free context window", "source": "builtin"},
    {"name": "/plan", "description": "Switch to read-only Plan mode before editing", "source": "builtin"},
    {"name": "/review", "description": "Review current Git changes for bugs and improvements", "source": "builtin"},
    {"name": "/clear", "description": "Start a fresh conversation thread", "source": "builtin"},
]


def list_slash_commands(cwd: str | None) -> list[dict[str, str]]:
    cmds = list(BUILTIN_COMMANDS)
    seen = {c["name"] for c in cmds}

    dirs: list[tuple[str, Path]] = [("global", data_dir() / "commands")]
    if cwd:
        root = Path(cwd)
        dirs.extend([("workspace", root / ".xone" / "commands"), ("claude", root / ".claude" / "commands")])

    for source, folder in dirs:
        if not folder.is_dir():
            continue
        for md in sorted(folder.glob("*.md")):
            name = "/" + md.stem
            if name in seen:
                continue
            seen.add(name)
            first_line = ""
            try:
                for line in md.read_text(encoding="utf-8", errors="replace").splitlines():
                    s = line.strip().lstrip("#").strip()
                    if s:
                        first_line = s[:90]
                        break
            except OSError:
                pass
            cmds.append(
                {
                    "name": name,
                    "description": first_line or f"Custom command from {md.name}",
                    "source": source,
                    "path": str(md),
                }
            )
    from . import plugins

    for pc in plugins.active_plugin_commands(cwd):
        name = pc["name"]
        if name in seen:
            continue
        seen.add(name)
        cmds.append(pc)
    return cmds


def expand_slash_command(message: str, cwd: str | None) -> tuple[str, dict[str, Any]]:
    stripped = message.strip()
    if not stripped.startswith("/"):
        return message, {}
    parts = stripped.split(None, 1)
    cmd = parts[0].lower()
    arg = parts[1].strip() if len(parts) > 1 else ""

    if cmd == "/compact":
        return arg or "Summarize our progress so far concisely.", {"force_compact": True}
    if cmd == "/plan":
        return arg or "Explore the workspace and propose a step-by-step plan before editing.", {"force_plan": True}
    if cmd == "/review":
        return (
            f"Run `git diff` and `git status` using bash, then review the changes for bugs, edge cases, and code quality. {arg}".strip(),
            {},
        )

    for info in list_slash_commands(cwd):
        if info["name"].lower() == cmd and "path" in info:
            try:
                body = Path(info["path"]).read_text(encoding="utf-8", errors="replace").strip()
                expanded = f"{body}\n\nUser arguments: {arg}" if arg else body
                return expanded, {}
            except OSError:
                break
    return message, {}


def _load_hooks(cwd: str | None) -> dict[str, list[str]]:
    merged: dict[str, list[str]] = {"pre_tool": [], "post_tool": []}
    candidates = [data_dir() / "hooks.json"]
    if cwd:
        candidates.append(Path(cwd) / ".xone" / "hooks.json")
    for p in candidates:
        if not p.is_file():
            continue
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for key in ("pre_tool", "post_tool"):
                    vals = raw.get(key)
                    if isinstance(vals, list):
                        merged[key].extend(str(v) for v in vals if isinstance(v, str) and v.strip())
        except (OSError, json.JSONDecodeError):
            continue
    return merged


async def run_lifecycle_hooks(
    phase: str,
    tool_name: str,
    arguments: dict[str, Any],
    cwd: str | None,
) -> tuple[bool, str]:
    """Run configured pre_tool/post_tool shell hooks. Returns (allow, message)."""
    hooks = _load_hooks(cwd).get(phase, [])
    if not hooks:
        return True, ""
    env = dict(os.environ)
    env["XONE_HOOK_PHASE"] = phase
    env["XONE_TOOL_NAME"] = tool_name
    env["XONE_TOOL_PATH"] = str(arguments.get("path") or "")

    outputs: list[str] = []
    for cmd in hooks:
        proc = await asyncio.create_subprocess_shell(
            cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd=cwd or None,
            env=env,
        )
        try:
            out_b, err_b = await asyncio.wait_for(proc.communicate(), timeout=10)
        except asyncio.TimeoutError:
            proc.kill()
            continue
        txt = (out_b.decode(errors="replace") + err_b.decode(errors="replace")).strip()
        if proc.returncode != 0 and phase == "pre_tool":
            return False, txt or f"Blocked by pre_tool hook: {cmd}"
        if txt:
            outputs.append(txt[:500])
    return True, "\n".join(outputs)
