"""Experience & Actuator Priority Memory: learns which actuators worked best and ranks them first."""

from __future__ import annotations

import json
import threading
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .paths import data_dir

_LOCK = threading.Lock()


@dataclass
class ActuatorExperience:
    category: str  # printer | scanner | adb | serial | workstation | smarthome | mqtt
    target_id: str
    label: str = ""
    success_count: int = 0
    fail_count: int = 0
    last_used_at: float = 0.0
    last_success_at: float | None = None
    last_context: str = ""


def _store_path() -> Path:
    return data_dir() / "experience.json"


def _load_all_unlocked() -> list[ActuatorExperience]:
    path = _store_path()
    if not path.is_file():
        return []
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(raw, list):
            return []
        return [ActuatorExperience(**item) for item in raw if isinstance(item, dict) and item.get("target_id")]
    except (OSError, json.JSONDecodeError, TypeError):
        return []


def _save_all_unlocked(items: list[ActuatorExperience]) -> None:
    _store_path().write_text(json.dumps([asdict(x) for x in items], indent=2), encoding="utf-8")


def record_outcome(
    category: str,
    target_id: str,
    *,
    label: str = "",
    success: bool = True,
    context: str = "",
) -> ActuatorExperience:
    """Record a successful or failed actuator interaction."""
    clean_id = (target_id or "").strip()
    if not clean_id:
        return ActuatorExperience(category=category, target_id="")
    now = time.time()
    with _LOCK:
        items = _load_all_unlocked()
        found: ActuatorExperience | None = None
        for item in items:
            if item.category == category and item.target_id == clean_id:
                found = item
                break
        if found is None:
            found = ActuatorExperience(category=category, target_id=clean_id, label=label or clean_id)
            items.append(found)
        elif label:
            found.label = label

        if success:
            found.success_count += 1
            found.last_success_at = now
        else:
            found.fail_count += 1
        found.last_used_at = now
        if context:
            found.last_context = context[:160]

        _save_all_unlocked(items)
        return found


def list_experience(category: str | None = None) -> list[ActuatorExperience]:
    with _LOCK:
        items = _load_all_unlocked()
    if category:
        items = [i for i in items if i.category == category]
    return sorted(
        items,
        key=lambda i: (i.success_count - i.fail_count, i.last_success_at or 0.0, i.last_used_at),
        reverse=True,
    )


def clear_experience(category: str | None = None, target_id: str | None = None) -> int:
    with _LOCK:
        items = _load_all_unlocked()
        if category is None and target_id is None:
            removed = len(items)
            _save_all_unlocked([])
            return removed
        kept = [
            i
            for i in items
            if not (
                (category is None or i.category == category)
                and (target_id is None or i.target_id == target_id)
            )
        ]
        removed = len(items) - len(kept)
        _save_all_unlocked(kept)
        return removed


def rank_items(category: str, items: list[dict[str, Any]], id_key: str) -> list[dict[str, Any]]:
    """Sort a list of actuator dicts so previously successful ones come first with `preferred=True`."""
    exp_map = {e.target_id: e for e in list_experience(category)}
    if not exp_map:
        return [{**item, "preferred": False} for item in items]

    def _sort_key(item: dict[str, Any]) -> tuple[int, int, float]:
        tid = str(item.get(id_key) or "")
        exp = exp_map.get(tid)
        if exp is None or exp.success_count <= 0:
            return (0, 0, 0.0)
        return (1, exp.success_count - exp.fail_count, exp.last_success_at or 0.0)

    ranked = sorted(items, key=_sort_key, reverse=True)
    out: list[dict[str, Any]] = []
    for idx, item in enumerate(ranked):
        tid = str(item.get(id_key) or "")
        exp = exp_map.get(tid)
        is_preferred = idx == 0 and exp is not None and exp.success_count > 0
        enriched = {**item, "preferred": is_preferred}
        if exp is not None:
            enriched["experience"] = {
                "success_count": exp.success_count,
                "fail_count": exp.fail_count,
                "last_used_at": exp.last_used_at,
            }
        out.append(enriched)
    return out


def get_preferred_summary(limit_per_category: int = 2) -> dict[str, list[dict[str, Any]]]:
    """Return top preferred actuators per category for assistant context."""
    grouped: dict[str, list[dict[str, Any]]] = {}
    for exp in list_experience():
        if exp.success_count <= 0:
            continue
        bucket = grouped.setdefault(exp.category, [])
        if len(bucket) < limit_per_category:
            bucket.append(
                {
                    "target_id": exp.target_id,
                    "label": exp.label or exp.target_id,
                    "success_count": exp.success_count,
                    "fail_count": exp.fail_count,
                    "last_context": exp.last_context,
                }
            )
    return grouped


def format_experience_prompt_block() -> str:
    summary = get_preferred_summary(limit_per_category=2)
    if not summary:
        return ""
    lines = ["PREFERRED ACTUATORS FROM PAST EXPERIENCE (prioritize these first before checking others):"]
    for cat, entries in summary.items():
        desc = ", ".join(f"{e['label']} (id={e['target_id']}, ok={e['success_count']})" for e in entries)
        lines.append(f"- {cat}: {desc}")
    return "\n".join(lines)
