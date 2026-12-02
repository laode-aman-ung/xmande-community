"""Per-turn file checkpoints, unified diffs, and one-click rollback."""

from __future__ import annotations

import difflib
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path

_LOCK = threading.Lock()
_CHECKPOINTS: dict[str, "FileCheckpoint"] = {}


@dataclass
class FileSnapshot:
    path: str
    existed: bool
    original_content: str


@dataclass
class FileCheckpoint:
    checkpoint_id: str
    thread_id: str
    created_at: float = field(default_factory=time.time)
    snapshots: dict[str, FileSnapshot] = field(default_factory=dict)


def create_checkpoint(thread_id: str = "default") -> FileCheckpoint:
    cp = FileCheckpoint(checkpoint_id=f"cp-{uuid.uuid4().hex[:8]}", thread_id=thread_id)
    with _LOCK:
        _CHECKPOINTS[cp.checkpoint_id] = cp
    return cp


def snapshot_before_write(checkpoint_id: str | None, target: Path) -> None:
    if not checkpoint_id:
        return
    key = str(target.resolve())
    with _LOCK:
        cp = _CHECKPOINTS.get(checkpoint_id)
        if cp is None or key in cp.snapshots:
            return
        existed = target.is_file()
        orig = target.read_text(encoding="utf-8", errors="replace") if existed else ""
        cp.snapshots[key] = FileSnapshot(path=key, existed=existed, original_content=orig)


def compute_diff(checkpoint_id: str | None, target: Path, new_content: str) -> str:
    orig = ""
    if checkpoint_id:
        with _LOCK:
            cp = _CHECKPOINTS.get(checkpoint_id)
            snap = cp.snapshots.get(str(target.resolve())) if cp else None
            if snap:
                orig = snap.original_content
    lines = list(
        difflib.unified_diff(
            orig.splitlines(keepends=True),
            new_content.splitlines(keepends=True),
            fromfile=f"a/{target.name}",
            tofile=f"b/{target.name}",
            n=2,
        )
    )
    diff = "".join(lines)
    return diff[:4000] + ("\n[...diff truncated...]" if len(diff) > 4000 else "")


def revert_checkpoint(checkpoint_id: str) -> list[str]:
    with _LOCK:
        cp = _CHECKPOINTS.get(checkpoint_id)
    if cp is None:
        return []
    reverted: list[str] = []
    for snap in cp.snapshots.values():
        p = Path(snap.path)
        if snap.existed:
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(snap.original_content, encoding="utf-8")
        elif p.is_file():
            p.unlink()
        reverted.append(snap.path)
    return reverted


def list_checkpoints_for_thread(thread_id: str) -> list[FileCheckpoint]:
    """Checkpoints for this thread that actually touched a file, oldest first."""
    with _LOCK:
        cps = [cp for cp in _CHECKPOINTS.values() if cp.thread_id == thread_id and cp.snapshots]
    return sorted(cps, key=lambda c: c.created_at)


def revert_latest_for_thread(thread_id: str, count: int = 1) -> list[str]:
    """Revert the most recent `count` edit checkpoints for this thread, newest first.

    Lets the model undo on request (the user asking to revert/undo a change) without the
    checkpoint_id ever having been shown in the conversation — the UI no longer surfaces a
    per-edit revert card, so this is the only way a past edit gets rolled back.
    """
    cps = list_checkpoints_for_thread(thread_id)
    if not cps:
        return []
    targets = cps[-max(1, count):]
    reverted: list[str] = []
    for cp in reversed(targets):
        reverted.extend(revert_checkpoint(cp.checkpoint_id))
    return reverted
