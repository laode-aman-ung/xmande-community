"""Claude-style Memory System for XMANDE (Workspace & Non-Workspace):

1. Instruction files: global `data_dir()/XMANDE.md` + per-workspace `XMANDE.md` / `.xone/XMANDE.md` / `CLAUDE.md`.
2. Topic-based persistent memories: global (Non-Workspace) and per-workspace JSON stores.
3. Cross-thread conversation search index: synced from desktop threads per user.
4. Auto-compaction: condenses long conversation histories so context windows don't overflow.
"""

from __future__ import annotations

import hashlib
import json
import threading
import time
import uuid
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .llm.base import Message
from .paths import data_dir, user_scope

_LOCK = threading.Lock()
_MAX_INSTRUCTION_CHARS = 12_000
_COMPACT_MSG_THRESHOLD = 24
_COMPACT_CHAR_THRESHOLD = 36_000
_KEEP_RECENT_MSGS = 10


@dataclass
class MemoryEntry:
    id: str
    topic: str
    content: str
    scope: str  # "global" | "workspace"
    workspace_path: str = ""
    updated_at: float = 0.0


def _memories_dir() -> Path:
    d = data_dir() / "memories"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _workspace_key(cwd: str) -> str:
    norm = str(Path(cwd).resolve()).lower()
    return hashlib.sha256(norm.encode("utf-8")).hexdigest()[:12]


def _memory_file(scope: str, cwd: str | None) -> Path:
    if scope == "workspace" and cwd:
        return _memories_dir() / f"ws_{_workspace_key(cwd)}.json"
    return _memories_dir() / "global.json"


def _load_entries_unlocked(path: Path) -> list[MemoryEntry]:
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return []
        return [MemoryEntry(**item) for item in raw if isinstance(item, dict) and item.get("id")]
    except (OSError, json.JSONDecodeError, TypeError):
        return []


def _save_entries_unlocked(path: Path, items: list[MemoryEntry]) -> None:
    path.write_text(json.dumps([asdict(x) for x in items], indent=2), encoding="utf-8")


def save_memory(
    topic: str,
    content: str,
    *,
    scope: str = "auto",
    cwd: str | None = None,
) -> MemoryEntry:
    resolved_scope = "workspace" if (scope == "workspace" or (scope == "auto" and cwd)) else "global"
    ws_path = str(Path(cwd).resolve()) if (resolved_scope == "workspace" and cwd) else ""
    path = _memory_file(resolved_scope, cwd)
    clean_topic = topic.strip()
    clean_content = content.strip()
    now = time.time()

    with _LOCK:
        items = _load_entries_unlocked(path)
        for item in items:
            if item.topic.lower() == clean_topic.lower():
                item.topic = clean_topic
                item.content = clean_content
                item.updated_at = now
                _save_entries_unlocked(path, items)
                return item
        entry = MemoryEntry(
            id=f"mem-{uuid.uuid4().hex[:8]}",
            topic=clean_topic,
            content=clean_content,
            scope=resolved_scope,
            workspace_path=ws_path,
            updated_at=now,
        )
        items.append(entry)
        _save_entries_unlocked(path, items)
        return entry


def list_memories(
    *,
    scope: str | None = None,
    cwd: str | None = None,
    query: str | None = None,
) -> list[MemoryEntry]:
    with _LOCK:
        entries: list[MemoryEntry] = []
        if scope in (None, "all", "global"):
            entries.extend(_load_entries_unlocked(_memory_file("global", None)))
        if cwd and scope in (None, "all", "workspace"):
            entries.extend(_load_entries_unlocked(_memory_file("workspace", cwd)))

    q = (query or "").strip().lower()
    if q:
        entries = [e for e in entries if q in e.topic.lower() or q in e.content.lower()]
    return sorted(entries, key=lambda e: e.updated_at, reverse=True)


def delete_memory(target_id_or_topic: str, *, scope: str | None = None, cwd: str | None = None) -> int:
    needle = target_id_or_topic.strip().lower()
    removed = 0
    targets = []
    if scope in (None, "all", "global"):
        targets.append(_memory_file("global", None))
    if cwd and scope in (None, "all", "workspace"):
        targets.append(_memory_file("workspace", cwd))

    with _LOCK:
        for path in targets:
            items = _load_entries_unlocked(path)
            kept = [e for e in items if e.id.lower() != needle and e.topic.lower() != needle]
            if len(kept) != len(items):
                removed += len(items) - len(kept)
                _save_entries_unlocked(path, kept)
    return removed


# --- Global & Workspace Instruction Files (XMANDE.md / CLAUDE.md) ---


def global_instructions_path() -> Path:
    return data_dir() / "XMANDE.md"


def read_global_instructions() -> str:
    p = global_instructions_path()
    if not p.is_file():
        return ""
    return p.read_text(encoding="utf-8", errors="replace")[:_MAX_INSTRUCTION_CHARS].strip()


def write_global_instructions(content: str) -> str:
    p = global_instructions_path()
    p.write_text(content, encoding="utf-8")
    return str(p)


def load_instruction_files(cwd: str | None = None) -> list[tuple[str, str]]:
    """Load global XMANDE.md and workspace XMANDE.md / .xone/XMANDE.md / CLAUDE.md."""
    docs: list[tuple[str, str]] = []
    global_text = read_global_instructions()
    if global_text:
        docs.append(("Global XMANDE.md", global_text))

    if cwd:
        root = Path(cwd)
        seen: set[Path] = set()
        for rel in ("XMANDE.md", ".xone/XMANDE.md", "CLAUDE.md"):
            candidate = (root / rel).resolve()
            if candidate in seen or not candidate.is_file():
                continue
            seen.add(candidate)
            text = candidate.read_text(encoding="utf-8", errors="replace")[:_MAX_INSTRUCTION_CHARS].strip()
            if text:
                docs.append((f"Workspace {rel}", text))
    return docs


def format_memory_prompt_block(cwd: str | None = None) -> str:
    sections: list[str] = []

    for title, content in load_instruction_files(cwd):
        sections.append(f"[{title}]\n{content}")

    global_mems = list_memories(scope="global")
    ws_mems = list_memories(scope="workspace", cwd=cwd) if cwd else []
    if global_mems or ws_mems:
        lines = ["PERSISTENT MEMORIES (use remember_fact / recall_memories / forget_memory to maintain):"]
        for m in ws_mems[:12]:
            lines.append(f"- [workspace:{m.topic}] {m.content}")
        for m in global_mems[:12]:
            lines.append(f"- [global:{m.topic}] {m.content}")
        sections.append("\n".join(lines))

    return "\n\n".join(sections)


# --- Cross-Thread Conversation Search Index ---


def _thread_index_path(user_id: int | None) -> Path:
    d = data_dir() / "thread_index"
    d.mkdir(parents=True, exist_ok=True)
    return d / f"{user_scope(user_id)}.json"


def sync_thread_snapshot(user_id: int | None, thread_data: dict[str, Any]) -> None:
    tid = str(thread_data.get("id") or "").strip()
    if not tid:
        return
    path = _thread_index_path(user_id)
    with _LOCK:
        items: list[dict[str, Any]] = []
        if path.is_file():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
                if isinstance(raw, list):
                    items = [x for x in raw if isinstance(x, dict) and x.get("id")]
            except (OSError, json.JSONDecodeError):
                items = []

        record = {
            "id": tid,
            "title": str(thread_data.get("title") or "Untitled"),
            "workspace_path": str(thread_data.get("workspace_path") or ""),
            "updated_at": float(thread_data.get("updated_at") or time.time()),
            "history": list(thread_data.get("history") or [])[-40:],
        }
        replaced = False
        for i, existing in enumerate(items):
            if existing.get("id") == tid:
                items[i] = record
                replaced = True
                break
        if not replaced:
            items.append(record)
        items.sort(key=lambda x: float(x.get("updated_at") or 0.0), reverse=True)
        path.write_text(json.dumps(items[:200], indent=2), encoding="utf-8")


def search_past_threads(
    user_id: int | None,
    query: str,
    *,
    workspace_path: str | None = None,
    limit: int = 8,
) -> list[dict[str, Any]]:
    path = _thread_index_path(user_id)
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return []
    except (OSError, json.JSONDecodeError):
        return []

    q = query.strip().lower()
    ws_norm = str(Path(workspace_path).resolve()).lower() if workspace_path else None
    matches: list[dict[str, Any]] = []

    for item in raw:
        if not isinstance(item, dict):
            continue
        item_ws = str(item.get("workspace_path") or "")
        if ws_norm and item_ws:
            if str(Path(item_ws).resolve()).lower() != ws_norm:
                continue
        elif ws_norm and not item_ws:
            continue

        title = str(item.get("title") or "")
        history = item.get("history") or []
        snippets: list[str] = []
        title_hit = bool(q and q in title.lower())
        for msg in history:
            if not isinstance(msg, dict):
                continue
            content = str(msg.get("content") or "")
            if not q or q in content.lower():
                role = str(msg.get("role") or "user")
                snippets.append(f"{role}: {content[:220]}")
        if title_hit or snippets:
            matches.append(
                {
                    "id": item.get("id"),
                    "title": title,
                    "workspace_path": item_ws,
                    "updated_at": item.get("updated_at"),
                    "snippets": snippets[-4:],
                }
            )
        if len(matches) >= limit:
            break
    return matches


# --- Auto-Compaction for Long Conversations ---


def compact_history(history: list[Message], *, max_messages: int = _COMPACT_MSG_THRESHOLD) -> list[Message]:
    """Condense older messages into a compact summary when a thread grows long."""
    total_chars = sum(len(m.content) for m in history)
    if len(history) <= max_messages and total_chars <= _COMPACT_CHAR_THRESHOLD:
        return history

    cutoff = max(0, len(history) - _KEEP_RECENT_MSGS)
    older = history[:cutoff]
    recent = history[cutoff:]
    if not older:
        return history

    summary_lines = ["[Earlier Conversation Summary — compacted automatically]:"]
    for m in older:
        snippet = " ".join(m.content.split())
        if len(snippet) > 180:
            snippet = snippet[:180] + "…"
        if snippet:
            summary_lines.append(f"- {m.role}: {snippet}")

    summary_text = "\n".join(summary_lines)
    if len(summary_text) > 6000:
        summary_text = summary_text[:6000] + "\n…"

    return [Message(role="system", content=summary_text), *recent]
