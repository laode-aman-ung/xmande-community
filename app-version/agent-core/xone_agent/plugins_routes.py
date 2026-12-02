from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel

from xone_agent import plugins

router = APIRouter(prefix="/plugins", tags=["plugins"])


class TogglePluginRequest(BaseModel):
    enabled: bool


class InstallPluginRequest(BaseModel):
    source_path: str


@router.get("")
def get_plugins(cwd: str | None = None) -> dict[str, object]:
    return {"plugins": plugins.list_plugins(cwd)}


@router.post("/{plugin_id}/toggle")
def toggle_plugin(plugin_id: str, body: TogglePluginRequest) -> dict[str, object]:
    return plugins.set_plugin_enabled(plugin_id, body.enabled)


@router.post("/install")
def install_plugin(body: InstallPluginRequest) -> dict[str, object]:
    try:
        installed = plugins.install_plugin_from_folder(body.source_path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"plugin": installed}


@router.delete("/{plugin_id}")
def delete_plugin(plugin_id: str) -> dict[str, object]:
    try:
        removed = plugins.uninstall_plugin(plugin_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    if not removed:
        raise HTTPException(status_code=404, detail=f"Global plugin '{plugin_id}' not found")
    return {"removed": True, "id": plugin_id}


@router.get("/{plugin_id}/ui/{file_path:path}")
def get_plugin_ui_file(plugin_id: str, file_path: str, cwd: str | None = None) -> FileResponse:
    target = plugins.resolve_plugin_ui_file(plugin_id, file_path, cwd=cwd)
    if target is None:
        raise HTTPException(status_code=404, detail="Plugin UI asset not found or plugin disabled")
    return FileResponse(target)
