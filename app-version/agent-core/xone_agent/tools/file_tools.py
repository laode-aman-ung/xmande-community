"""Filesystem & code search tools for the coding agent, scoped to the active workspace."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

from .. import checkpoints, workspace_context, workspace_sandbox
from .base import Tool

_SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next"}
_MAX_READ_LINES = 500
_MAX_READ_CHARS = 40_000


def _resolve(raw_path: str, cwd: str | None) -> Path:
    base_dir = Path(cwd) if cwd else (Path.home() / "XMANDE")
    target = Path(raw_path.strip())
    return target if target.is_absolute() else (base_dir / target)


class ReadFileTool(Tool):
    name = "read_file"
    description = (
        "Read a text or source code file with line numbers. Supports optional 1-based "
        "start_line and end_line to inspect specific sections efficiently."
    )
    parameters = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File path (relative to workspace or absolute)."},
            "start_line": {"type": "integer", "description": "1-based start line (default 1)."},
            "end_line": {"type": "integer", "description": "1-based end line inclusive."},
        },
        "required": ["path"],
    }

    def __init__(self, cwd: str | None = None, checkpoint_id: str | None = None) -> None:
        self._cwd = cwd
        self._checkpoint_id = checkpoint_id
        self.last_diff: tuple[str, str] | None = None

    async def run(self, arguments: dict[str, Any]) -> str:
        raw_path = arguments.get("path")
        if not isinstance(raw_path, str) or not raw_path.strip():
            return "Error: missing required argument 'path'."
        target = _resolve(raw_path, self._cwd)
        if not target.is_file():
            return f"Error: file not found at {target}."

        try:
            lines = target.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError as exc:
            return f"Error reading {target}: {exc}"

        total = len(lines)
        start = max(1, int(arguments.get("start_line") or 1))
        raw_end = arguments.get("end_line")
        end = min(total, int(raw_end)) if raw_end is not None else min(total, start + _MAX_READ_LINES - 1)
        if end - start + 1 > _MAX_READ_LINES:
            end = start + _MAX_READ_LINES - 1

        if start > total:
            return f"{target} has {total} lines (requested start_line={start})."

        numbered = [f"{idx}: {lines[idx - 1]}" for idx in range(start, end + 1)]
        out = "\n".join(numbered)
        if len(out) > _MAX_READ_CHARS:
            out = out[:_MAX_READ_CHARS] + "\n[...truncated...]"
        header = f"# {target} (lines {start}-{end} of {total})\n"
        return header + out


class WriteFileTool(Tool):
    name = "write_file"
    description = (
        "Create or overwrite a text file on disk. Use this whenever the user asks to "
        "create, generate, or save a file (code, notes, reports, Markdown, etc.). "
        "Relative paths are automatically saved inside the active workspace folder, "
        "and missing parent directories are created automatically."
    )
    parameters = {
        "type": "object",
        "properties": {
            "path": {
                "type": "string",
                "description": (
                    "File path relative to the active workspace folder (e.g. 'notes.md' or 'src/app.py'), "
                    "or an absolute path if the user explicitly specified one."
                ),
            },
            "content": {
                "type": "string",
                "description": "The full text content to write into the file.",
            },
        },
        "required": ["path", "content"],
    }

    def __init__(
        self,
        cwd: str | None = None,
        checkpoint_id: str | None = None,
        session_key: str = "",
        enforce_boundary: bool = False,
    ) -> None:
        self._cwd = cwd
        self._checkpoint_id = checkpoint_id
        self._session_key = session_key
        self._enforce_boundary = enforce_boundary
        self.last_diff: tuple[str, str] | None = None

    async def run(self, arguments: dict[str, Any]) -> str:
        raw_path = arguments.get("path")
        content = arguments.get("content")
        if not isinstance(raw_path, str) or not raw_path.strip():
            return "Error: missing required argument 'path'."
        if not isinstance(content, str):
            return "Error: missing required argument 'content'."

        target = _resolve(raw_path, self._cwd)
        if self._enforce_boundary and self._cwd:
            allowed, reason = workspace_sandbox.is_within_allowed_write_roots(target, self._cwd, self._session_key)
            if not allowed:
                return f"Error: {reason}"
        checkpoints.snapshot_before_write(self._checkpoint_id, target)
        diff = checkpoints.compute_diff(self._checkpoint_id, target, content)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
        self.last_diff = (str(target), diff)
        size = len(content.encode("utf-8"))
        return f"Saved file to {target} ({size} bytes)."


class EditFileTool(Tool):
    name = "edit_file"
    description = (
        "Apply a targeted edit to an existing file by replacing an exact target string "
        "with replacement text (prefer this over write_file when modifying existing code)."
    )
    parameters = {
        "type": "object",
        "properties": {
            "path": {"type": "string", "description": "File path (relative to workspace or absolute)."},
            "target": {"type": "string", "description": "Exact existing text block to replace."},
            "replacement": {"type": "string", "description": "New text to replace the target with."},
            "replace_all": {
                "type": "boolean",
                "description": "If true, replace all occurrences; otherwise require a unique match (default false).",
            },
        },
        "required": ["path", "target", "replacement"],
    }

    def __init__(
        self,
        cwd: str | None = None,
        checkpoint_id: str | None = None,
        session_key: str = "",
        enforce_boundary: bool = False,
    ) -> None:
        self._cwd = cwd
        self._checkpoint_id = checkpoint_id
        self._session_key = session_key
        self._enforce_boundary = enforce_boundary
        self.last_diff: tuple[str, str] | None = None

    async def run(self, arguments: dict[str, Any]) -> str:
        raw_path = arguments.get("path")
        target_str = arguments.get("target")
        replacement = arguments.get("replacement")
        replace_all = bool(arguments.get("replace_all", False))

        if not isinstance(raw_path, str) or not raw_path.strip():
            return "Error: missing required argument 'path'."
        if not isinstance(target_str, str) or not target_str:
            return "Error: missing required non-empty argument 'target'."
        if not isinstance(replacement, str):
            return "Error: missing required argument 'replacement'."

        path = _resolve(raw_path, self._cwd)
        if self._enforce_boundary and self._cwd:
            allowed, reason = workspace_sandbox.is_within_allowed_write_roots(path, self._cwd, self._session_key)
            if not allowed:
                return f"Error: {reason}"
        if not path.is_file():
            return f"Error: file not found at {path}."

        content = path.read_text(encoding="utf-8", errors="replace")
        count = content.count(target_str)
        if count == 0:
            return f"Error: target text not found in {path}."
        if count > 1 and not replace_all:
            return (
                f"Error: target matched {count} times in {path}. "
                "Include more surrounding lines to make it unique or set replace_all=true."
            )

        updated = content.replace(target_str, replacement) if replace_all else content.replace(target_str, replacement, 1)
        checkpoints.snapshot_before_write(self._checkpoint_id, path)
        diff = checkpoints.compute_diff(self._checkpoint_id, path, updated)
        path.write_text(updated, encoding="utf-8")
        self.last_diff = (str(path), diff)
        replaced_n = count if replace_all else 1
        return f"Edited {path}: replaced {replaced_n} occurrence(s)."


class RevertLastEditTool(Tool):
    name = "revert_last_edit"
    description = (
        "Undo the most recent file edit(s) you made (write_file/edit_file) in this conversation, "
        "restoring each affected file to its content from before that edit. Only call this when the "
        "user explicitly asks to revert, undo, or roll back a change you made — never on your own "
        "initiative. 'count' undoes that many of your most recent edit turns (default 1, newest first)."
    )
    parameters = {
        "type": "object",
        "properties": {
            "count": {
                "type": "integer",
                "description": "How many of the most recent edit turns to undo (default 1).",
            },
        },
        "required": [],
    }

    def __init__(self, thread_id: str = "default") -> None:
        self._thread_id = thread_id

    async def run(self, arguments: dict[str, Any]) -> str:
        count = int(arguments.get("count") or 1)
        reverted = checkpoints.revert_latest_for_thread(self._thread_id, count)
        if not reverted:
            return "Nothing to revert: no tracked edits found for this conversation."
        return "Reverted " + ", ".join(sorted(set(reverted)))


class GlobFilesTool(Tool):
    name = "glob_files"
    description = "Find files matching a glob pattern (e.g. '**/*.py', 'src/**/*.tsx') in the workspace."
    parameters = {
        "type": "object",
        "properties": {
            "pattern": {"type": "string", "description": "Glob pattern to match."},
            "path": {"type": "string", "description": "Base directory (defaults to active workspace)."},
            "limit": {"type": "integer", "description": "Max results (default 100)."},
        },
        "required": ["pattern"],
    }

    def __init__(self, cwd: str | None = None, checkpoint_id: str | None = None) -> None:
        self._cwd = cwd
        self._checkpoint_id = checkpoint_id
        self.last_diff: tuple[str, str] | None = None

    async def run(self, arguments: dict[str, Any]) -> str:
        pattern = str(arguments.get("pattern") or "").strip()
        if not pattern:
            return "Error: missing required argument 'pattern'."
        base = _resolve(str(arguments.get("path") or "."), self._cwd)
        if not base.is_dir():
            return f"Error: directory not found at {base}."
        limit = max(1, min(500, int(arguments.get("limit") or 100)))

        results: list[str] = []
        for match in sorted(base.glob(pattern)):
            if not match.is_file():
                continue
            rel = match.relative_to(base)
            if any(part in _SKIP_DIRS for part in rel.parts):
                continue
            results.append(str(rel).replace("\\", "/"))
            if len(results) >= limit:
                break
        if not results:
            return (
                f"No files matched '{pattern}' in {base}. "
                "If the user asked about files outside this workspace, call locate_external_context."
            )
        return "\n".join(results)


class GrepSearchTool(Tool):
    name = "grep_search"
    description = "Search for a regex or literal text pattern across files in the workspace."
    parameters = {
        "type": "object",
        "properties": {
            "pattern": {"type": "string", "description": "Regex pattern to search for."},
            "path": {"type": "string", "description": "File or directory to search (defaults to workspace)."},
            "glob": {"type": "string", "description": "Optional filename filter (e.g. '*.py')."},
            "case_sensitive": {"type": "boolean", "description": "Case-sensitive search (default true)."},
            "limit": {"type": "integer", "description": "Max matching lines (default 80)."},
        },
        "required": ["pattern"],
    }

    def __init__(self, cwd: str | None = None, checkpoint_id: str | None = None) -> None:
        self._cwd = cwd
        self._checkpoint_id = checkpoint_id
        self.last_diff: tuple[str, str] | None = None

    async def run(self, arguments: dict[str, Any]) -> str:
        pattern_raw = str(arguments.get("pattern") or "")
        if not pattern_raw:
            return "Error: missing required argument 'pattern'."
        flags = 0 if arguments.get("case_sensitive", True) else re.IGNORECASE
        try:
            regex = re.compile(pattern_raw, flags)
        except re.error:
            regex = re.compile(re.escape(pattern_raw), flags)

        target = _resolve(str(arguments.get("path") or "."), self._cwd)
        if not target.exists():
            return f"Error: path not found at {target}."

        file_glob = str(arguments.get("glob") or "").strip()
        limit = max(1, min(300, int(arguments.get("limit") or 80)))
        hits: list[str] = []

        def _scan_file(fp: Path, display_base: Path) -> None:
            if len(hits) >= limit:
                return
            try:
                raw = fp.read_bytes()
            except OSError:
                return
            if b"\x00" in raw[:4096]:
                return
            text = raw.decode("utf-8", errors="replace")
            rel = str(fp.relative_to(display_base)).replace("\\", "/") if fp != display_base else fp.name
            for line_no, line in enumerate(text.splitlines(), start=1):
                if regex.search(line):
                    hits.append(f"{rel}:{line_no}: {line[:220]}")
                    if len(hits) >= limit:
                        return

        if target.is_file():
            _scan_file(target, target)
        else:
            for root, dirs, files in os.walk(target):
                dirs[:] = [d for d in sorted(dirs) if d not in _SKIP_DIRS]
                for fname in sorted(files):
                    fp = Path(root) / fname
                    if file_glob and not fp.match(file_glob):
                        continue
                    _scan_file(fp, target)
                    if len(hits) >= limit:
                        break
                if len(hits) >= limit:
                    break

        return (
            "\n".join(hits)
            if hits
            else f"No matches for '{pattern_raw}' in {target}. If needed, call locate_external_context to search outside the workspace."
        )


class LocateExternalContextTool(Tool):
    name = "locate_external_context"
    description = (
        "Expand file/folder search OUTSIDE the active workspace (sibling projects, parent folder, "
        "~/XMANDE, ~/Documents, ~/Desktop, and XMANDE data dir) when requested context is not found "
        "inside the active workspace."
    )
    parameters = {
        "type": "object",
        "properties": {
            "query": {
                "type": "string",
                "description": "Filename, folder name, or keyword to locate outside the active workspace.",
            },
            "max_results": {"type": "integer", "description": "Maximum paths to return (default 25)."},
        },
        "required": ["query"],
    }

    def __init__(self, cwd: str | None = None, checkpoint_id: str | None = None) -> None:
        self._cwd = cwd
        self._checkpoint_id = checkpoint_id
        self.last_diff: tuple[str, str] | None = None

    async def run(self, arguments: dict[str, Any]) -> str:
        query = str(arguments.get("query") or "").strip()
        if not query:
            return "Error: missing required argument 'query'."
        max_results = max(1, min(60, int(arguments.get("max_results") or 25)))
        hits = workspace_context.search_external_context(query, cwd=self._cwd, max_results=max_results)
        return json.dumps({"query": query, "matches": hits}, indent=2)
