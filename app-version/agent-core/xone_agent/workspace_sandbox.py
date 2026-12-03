"""Layered workspace hygiene & sandboxing (adapted from Claude Code's isolation model):

1. Isolated per-session scratch directory (`XONE_SCRATCH_DIR`, `TMP`, `TEMP`, `TMPDIR`)
   so one-off scripts and temp artifacts never clutter the user's project folder.
2. Filesystem write boundary check keeping `write_file` / `edit_file` inside the active
   workspace (or the session scratch dir / XMANDE data dir).
3. Command safety guard blocking catastrophic system-wide destructive shell commands.
"""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

from .paths import data_dir

_DANGEROUS_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?:^|[;&|]\s*)rm\s+-[^\n]*r[^\n]*f[^\n]*\s+/(?:\s|$|\*)", re.IGNORECASE), "Blocked recursive delete on root '/'."),
    (re.compile(r"(?:^|[;&|]\s*)rm\s+-[^\n]*r[^\n]*f[^\n]*\s+~(?:/|\s|$)", re.IGNORECASE), "Blocked recursive delete on home '~'."),
    (re.compile(r"\bmkfs(?:\.\w+)?\b", re.IGNORECASE), "Blocked filesystem format command (mkfs)."),
    (re.compile(r"\bdd\b[^\n]*\bof=/dev/(?:sd|nvme|hd|vd|disk)", re.IGNORECASE), "Blocked raw disk write (dd to /dev/*)."),
    (re.compile(r"(?:^|[;&|]\s*)format\s+[a-z]:", re.IGNORECASE), "Blocked disk format command."),
    (re.compile(r"Remove-Item\b[^\n]*-Recurse[^\n]*C:\\Windows", re.IGNORECASE), "Blocked recursive delete on C:\\Windows."),
    (re.compile(r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:", re.IGNORECASE), "Blocked fork bomb."),
)


def _safe_session_slug(session_key: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9._-]+", "_", (session_key or "default").strip())
    return cleaned.strip("._") or "default"


def scratch_dir_for(session_key: str = "") -> Path:
    """Return (and create) the isolated scratch directory for a session/thread."""
    path = data_dir() / "scratch" / _safe_session_slug(session_key)
    path.mkdir(parents=True, exist_ok=True)
    return path


def cleanup_scratch(session_key: str = "") -> int:
    """Remove all files in the session's scratch directory; returns count removed."""
    target = data_dir() / "scratch" / _safe_session_slug(session_key)
    if not target.is_dir():
        return 0
    removed = sum(1 for _ in target.rglob("*") if _.is_file())
    shutil.rmtree(target, ignore_errors=True)
    return removed


def is_within_allowed_write_roots(
    target: Path,
    cwd: str | None,
    session_key: str = "",
) -> tuple[bool, str]:
    """Ensure file writes stay inside the active workspace, session scratch dir, or XMANDE data dir."""
    try:
        resolved = target.resolve()
    except OSError:
        resolved = target.absolute()

    workspace_root = (Path(cwd) if cwd else (Path.home() / "XMANDE")).resolve()
    scratch_root = scratch_dir_for(session_key).resolve()
    xone_data_root = data_dir().resolve()

    for root in (workspace_root, scratch_root, xone_data_root):
        if resolved == root or root in resolved.parents:
            return True, ""

    return (
        False,
        f"Blocked write outside active workspace ({workspace_root}): {resolved}. "
        f"Use a workspace-relative path or XONE_SCRATCH_DIR ({scratch_root}) for temporary files.",
    )


def check_bash_command_safety(command: str) -> tuple[bool, str | None]:
    """Reject catastrophic system-wide destructive commands before spawning a shell."""
    text = (command or "").strip()
    if not text:
        return False, "Empty command."
    for pattern, reason in _DANGEROUS_PATTERNS:
        if pattern.search(text):
            return False, reason
    return True, None


def sandbox_env_for(session_key: str = "") -> dict[str, str]:
    """Build subprocess environment redirecting temp/scratch paths away from the workspace."""
    env = os.environ.copy()
    scratch = str(scratch_dir_for(session_key))
    env["XONE_SCRATCH_DIR"] = scratch
    env["TMPDIR"] = scratch
    env["TEMP"] = scratch
    env["TMP"] = scratch
    return env
