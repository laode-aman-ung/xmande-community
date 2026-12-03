"""Automatic Workspace Context Builder & @path mention resolver for XMANDE."""

from __future__ import annotations

import base64
import json
import mimetypes
import os
import re
import subprocess
from pathlib import Path
from typing import Any

from . import documents
from .llm.base import ImageAttachment
from .paths import data_dir

_SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".next", ".pytest_cache"}
_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".webp", ".tif", ".tiff", ".gif"}
_DOC_SUFFIXES = {".pdf", ".docx", ".xlsx", ".xlsm", ".pptx"}
_MENTION_RE = re.compile(r'@"([^"]+)"|@([A-Za-z0-9_./\\:-]+)')


def _run_git(cwd: Path, args: list[str], timeout_s: float = 2.0) -> str:
    try:
        res = subprocess.run(
            ["git", *args],
            cwd=str(cwd),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_s,
            check=False,
        )
        return res.stdout.strip() if res.returncode == 0 else ""
    except Exception:  # noqa: BLE001
        return ""


def _git_snapshot(cwd: Path) -> str:
    if not _run_git(cwd, ["rev-parse", "--is-inside-work-tree"]):
        return ""
    branch = _run_git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]) or "detached"
    status = _run_git(cwd, ["status", "-s"])
    commits = _run_git(cwd, ["log", "-n", "5", "--oneline"])

    lines = [f"Git branch: {branch}"]
    if status:
        status_lines = status.splitlines()[:15]
        lines.append("Git status (modified/untracked):\n" + "\n".join(f"  {s}" for s in status_lines))
        if len(status.splitlines()) > 15:
            lines.append(f"  ... (+{len(status.splitlines()) - 15} more)")
    else:
        lines.append("Git status: clean")
    if commits:
        lines.append("Recent commits:\n" + "\n".join(f"  {c}" for c in commits.splitlines()))
    return "\n".join(lines)


def _detect_stack(cwd: Path) -> list[str]:
    stacks: list[str] = []
    pkg_json = cwd / "package.json"
    if pkg_json.is_file():
        try:
            data = json.loads(pkg_json.read_text(encoding="utf-8", errors="replace"))
            name = data.get("name") or cwd.name
            scripts = list((data.get("scripts") or {}).keys())[:8]
            stacks.append(f"Node/JS/TS ({name}; scripts: {', '.join(scripts) or 'none'})")
        except Exception:  # noqa: BLE001
            stacks.append("Node/JS/TS (package.json)")

    pyproject = cwd / "pyproject.toml"
    if pyproject.is_file():
        stacks.append("Python (pyproject.toml)")
    elif (cwd / "requirements.txt").is_file():
        stacks.append("Python (requirements.txt)")

    if (cwd / "Cargo.toml").is_file():
        stacks.append("Rust (Cargo.toml)")
    if (cwd / "go.mod").is_file():
        stacks.append("Go (go.mod)")
    if (cwd / "pubspec.yaml").is_file():
        stacks.append("Dart/Flutter (pubspec.yaml)")
    if (cwd / "pom.xml").is_file() or (cwd / "build.gradle").is_file():
        stacks.append("Java/JVM")
    return stacks


def _top_level_tree(cwd: Path, max_entries: int = 45) -> str:
    if not cwd.is_dir():
        return ""
    entries: list[str] = []
    try:
        children = sorted(cwd.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
    except OSError:
        return ""

    for child in children:
        if child.name in _SKIP_DIRS:
            continue
        if child.is_dir():
            entries.append(f"{child.name}/")
            try:
                sub = sorted(child.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
                for s in sub[:6]:
                    if s.name in _SKIP_DIRS:
                        continue
                    entries.append(f"  {child.name}/{s.name}{'/' if s.is_dir() else ''}")
                    if len(entries) >= max_entries:
                        break
            except OSError:
                pass
        else:
            entries.append(child.name)
        if len(entries) >= max_entries:
            break
    return "\n".join(entries)


def build_workspace_context_block(cwd: str | None) -> str:
    """Build an automatic project/workspace snapshot (stack, directory tree, Git status)."""
    if not cwd:
        return ""
    root = Path(cwd)
    if not root.is_dir():
        return f"=== WORKSPACE CONTEXT ===\nActive path (missing on disk): {root}"

    sections: list[str] = [f"=== WORKSPACE CONTEXT ({root}) ==="]
    stacks = _detect_stack(root)
    if stacks:
        sections.append("Detected stack: " + "; ".join(stacks))

    git_info = _git_snapshot(root)
    if git_info:
        sections.append(git_info)

    tree = _top_level_tree(root)
    if tree:
        sections.append("Workspace structure (top-level):\n" + tree)

    return "\n\n".join(sections)


def resolve_prompt_mentions(
    message: str,
    cwd: str | None,
) -> tuple[str, list[ImageAttachment]]:
    """Auto-resolve `@path` or `@"path"` mentions into inline context snippets & image attachments."""
    matches = _MENTION_RE.findall(message)
    if not matches:
        return "", []

    base_dir = Path(cwd) if cwd else (Path.home() / "XMANDE")
    blocks: list[str] = []
    images: list[ImageAttachment] = []
    seen: set[str] = set()

    for quoted, bare in matches:
        raw = (quoted or bare).strip()
        if not raw or raw in seen:
            continue
        seen.add(raw)

        candidate = Path(raw)
        if not candidate.is_absolute():
            candidate = base_dir / raw
            if not candidate.exists() and base_dir.parent.is_dir():
                # Fallback: check parent/sibling directories if not found in active workspace.
                parent_candidate = base_dir.parent / raw
                if parent_candidate.exists():
                    candidate = parent_candidate

        if not candidate.exists():
            blocks.append(f"[Referenced @{raw} — not found at {candidate}]")
            continue

        if candidate.is_dir():
            try:
                listing = sorted(p.name + ("/" if p.is_dir() else "") for p in candidate.iterdir())[:40]
                blocks.append(f"[Referenced directory {candidate}]:\n" + "\n".join(listing))
            except OSError as exc:
                blocks.append(f"[Referenced directory {candidate} — error: {exc}]")
            continue

        suffix = candidate.suffix.lower()
        if suffix in _IMAGE_SUFFIXES:
            try:
                raw_bytes = candidate.read_bytes()
                if len(raw_bytes) <= 5 * 1024 * 1024:
                    mime = mimetypes.guess_type(candidate.name)[0] or "image/png"
                    images.append(
                        ImageAttachment(
                            data_base64=base64.b64encode(raw_bytes).decode("ascii"),
                            mime_type=mime,
                            name=candidate.name,
                        )
                    )
                blocks.append(f"[Referenced image attached: {candidate}]")
            except OSError:
                blocks.append(f"[Referenced image {candidate} — unreadable]")
            continue

        if suffix in _DOC_SUFFIXES:
            try:
                text = documents.extract_text(candidate)[:6000]
                blocks.append(f"[Referenced document {candidate}]:\n{text}")
            except Exception as exc:  # noqa: BLE001
                blocks.append(f"[Referenced document {candidate} — error: {exc}]")
            continue

        try:
            raw_bytes = candidate.read_bytes()
            if b"\x00" in raw_bytes[:2048]:
                blocks.append(f"[Referenced binary file {candidate} ({len(raw_bytes)} bytes)]")
            else:
                text = raw_bytes.decode("utf-8", errors="replace")[:6000]
                blocks.append(f"[Referenced file {candidate}]:\n{text}")
        except OSError as exc:
            blocks.append(f"[Referenced file {candidate} — error: {exc}]")

    return "\n\n".join(blocks), images


def search_external_context(
    query: str,
    cwd: str | None = None,
    *,
    max_results: int = 25,
) -> list[dict[str, str]]:
    """Expand search outside the active workspace (sibling repos, parent dir, user home dirs, XMANDE data)."""
    needle = query.strip().lower()
    if not needle:
        return []

    roots: list[tuple[str, Path]] = []
    if cwd:
        ws = Path(cwd).resolve()
        if ws.parent.is_dir():
            roots.append(("parent_siblings", ws.parent))
    home = Path.home()
    for label, p in (
        ("xone_home", home / "XMANDE"),
        ("documents", home / "Documents"),
        ("desktop", home / "Desktop"),
        ("xone_data", data_dir()),
    ):
        if p.is_dir():
            roots.append((label, p))

    hits: list[dict[str, str]] = []
    seen_paths: set[str] = set()
    ws_resolved = str(Path(cwd).resolve()).lower() if cwd else ""

    for source_label, root in roots:
        root_depth = len(root.parts)
        for dirpath, dirnames, filenames in os.walk(root):
            cur = Path(dirpath)
            # Skip active workspace itself (already searched) and heavy directories.
            if ws_resolved and str(cur.resolve()).lower() == ws_resolved:
                dirnames[:] = []
                continue
            dirnames[:] = [d for d in sorted(dirnames) if d not in _SKIP_DIRS and not d.startswith(".")]
            if len(cur.parts) - root_depth >= 3:
                dirnames[:] = []

            for dname in dirnames:
                if needle in dname.lower():
                    full = str(cur / dname)
                    if full not in seen_paths:
                        seen_paths.add(full)
                        hits.append({"source": source_label, "kind": "dir", "path": full})
                        if len(hits) >= max_results:
                            return hits

            for fname in sorted(filenames):
                if needle in fname.lower():
                    full = str(cur / fname)
                    if full not in seen_paths:
                        seen_paths.add(full)
                        hits.append({"source": source_label, "kind": "file", "path": full})
                        if len(hits) >= max_results:
                            return hits
    return hits
