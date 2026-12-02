"""Offline OCR (text from photos/scans) with RapidOCR; its models ship in the package."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

_engine: Any = None
_lock = threading.Lock()


def _get_engine() -> Any:
    global _engine
    with _lock:
        if _engine is None:
            from rapidocr_onnxruntime import RapidOCR

            _engine = RapidOCR()
        return _engine


def _box_top_left(box: Any) -> tuple[float, float]:
    return min(p[1] for p in box), min(p[0] for p in box)


def image_to_text(image: Path | bytes) -> str:
    """Recognized text, line by line in reading order ('' if none)."""
    result, _ = _get_engine()(image if isinstance(image, bytes) else str(image))
    if not result:
        return ""
    items = sorted(((_box_top_left(box), text) for box, text, _score in result), key=lambda it: it[0])
    lines: list[list[tuple[float, str]]] = []
    last_top: float | None = None
    for (top, left), text in items:
        # Boxes whose tops are close belong to the same visual line.
        if last_top is not None and abs(top - last_top) < 12 and lines:
            lines[-1].append((left, text))
        else:
            lines.append([(left, text)])
            last_top = top
    return "\n".join(" ".join(t for _, t in sorted(line)) for line in lines)
