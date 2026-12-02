"""FastAPI routes for inspecting and managing Experience & Actuator Priority Memory."""

from __future__ import annotations

from dataclasses import asdict

from fastapi import APIRouter, Query

from . import experience

router = APIRouter(prefix="/experience", tags=["experience"])


@router.get("")
async def get_experience(category: str | None = Query(default=None)) -> dict:
    items = experience.list_experience(category=category)
    return {
        "items": [asdict(i) for i in items],
        "preferred": experience.get_preferred_summary(),
    }


@router.delete("")
async def delete_experience(
    category: str | None = Query(default=None),
    target_id: str | None = Query(default=None),
) -> dict[str, int]:
    removed = experience.clear_experience(category=category, target_id=target_id)
    return {"removed": removed}
