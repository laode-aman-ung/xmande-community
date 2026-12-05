"""Local-only FastAPI server exposing the agent over SSE.

Bound to 127.0.0.1 and spawned as a subprocess by the Electron main process, and
every request must carry the app's per-launch token (access.py) — localhost alone
doesn't keep out web pages open in the user's browser. API keys never cross into
xone_server (the social backend).
"""

from __future__ import annotations

import asyncio
import base64
import ctypes
import json
import os
import shutil
import string
import sys
import threading
from contextlib import asynccontextmanager
from collections.abc import AsyncIterator
from dataclasses import asdict
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel

from .access import ALLOWED_ORIGINS, AgentTokenMiddleware, RedactTokenFilter
from .agent import DEFAULT_SYSTEM_PROMPT, VOICE_MODE_PROMPT, Agent
from .config import clear_api_key, get_api_key, get_base_url, set_api_key, set_base_url
from .llm.base import ImageAttachment, Message, UsageEvent
from .llm.ollama_provider import get_ollama_base_url, list_ollama_models
from .llm.registry import create_provider, list_providers
from .tools.base import Tool
from .tools.bash_tool import BashTool, RunPythonInlineTool, run_shell
from .tools.browser_tools import (
    FillFormTool,
    FormNextPageTool,
    ListFormFieldsTool,
    OpenPageTool,
    ReadPageTool,
)
from .tools.device_tools import (
    AdbPairMobileTool,
    GetPreferredActuatorsTool,
    ListAdbDevicesTool,
    ListPrintersTool,
    ListScannersTool,
    ListSerialPortsTool,
    PrintDocumentTool,
    ScanFromDeviceTool,
    SerialDeviceCommandAskTool,
    SerialDeviceCommandTool,
    SerialListDevicesTool,
    SerialSendTool,
)
from .tools.document_tools import OcrImageTool, ReadDocumentTool, ViewImageTool
from .tools.email_tools import ComposeEmailTool, ReadEmailTool
from .tools.google_tools import GdriveListFilesTool, GdriveReadFileTool
from .tools.expenses_tools import AddExpenseTool, ExpenseSummaryTool
from .tools.app_verify_tools import (
    AppLogsTool,
    InspectGuiWindowTool,
    LaunchAppTool,
    StopAppTool,
    VerifyHttpEndpointTool,
    stop_all_managed_apps,
)
from .tools.background_task_tools import (
    CancelBackgroundTaskTool,
    ListBackgroundTasksTool,
    WaitBackgroundTasksTool,
)
from .tools.file_tools import (
    EditFileTool,
    GlobFilesTool,
    GrepSearchTool,
    LocateExternalContextTool,
    ReadFileTool,
    RevertLastEditTool,
    WriteFileTool,
)
from .tools.mcp_tools import build_mcp_tools
from .tools.memory_tools import (
    ForgetMemoryTool,
    RecallMemoriesTool,
    RememberFactTool,
    SearchPastConversationsTool,
)
from .tools.social_tools import (
    AddContactTool,
    LookupContactProfileTool,
    ReadConversationTool,
    UpsertContactProfileTool,
)
from .tools.tasks_tools import AddTaskTool, CompleteTaskTool, ListTasksTool
from .tools.notes_tools import AddNoteTool, SearchNotesTool
from .tools.pc_tools import PcControlTool, PcPowerTool, PcStatusTool
from .tools.android_tools import AndroidControlTool, AndroidPowerTool, AndroidStatusTool
from .tools.robot_tools import RobotActionTool, RobotListTool, RobotStopTool
from .tools.car_tools import CarActionAskTool, CarActionTool, CarStatusTool
from .tools.drone_tools import DroneFlyTool, DroneLandTool, DroneStatusTool
from .tools.boat_tools import BoatMoveTool, BoatStatusTool, BoatStopTool
from .tools.cast_tools import CastControlTool, CastDevicesTool, CastStatusTool, CastToTvTool
from .tools.schedule_tools import CancelScheduleTool, ListSchedulesTool, ScheduleTaskTool
from .tools.ble_tools import (
    BleDeviceCommandAskTool,
    BleDeviceCommandTool,
    BleListDevicesTool,
    BleReadSensorTool,
    BleScanTool,
    BluetoothAudioOutputsTool,
    BluetoothPairTool,
    BluetoothScanTool,
    BluetoothSendFileTool,
    BluetoothSetAudioOutputTool,
)
from .tools.smarthome_tools import (
    MqttDeviceCommandAskTool,
    MqttDeviceCommandTool,
    MqttListDevicesTool,
    MqttPublishTool,
    SmartHomeControlTool,
    SmartHomeGetStateTool,
    SmartHomeListDevicesTool,
)
from .tools.telegram_tools import ComposeTelegramMessageTool, ReadTelegramTool
from .tools.web_tools import FetchUrlTool, WeatherTool, WebSearchTool
from .tools.whatsapp_tools import ComposeWhatsAppMessageTool, ReadWhatsAppTool
from .tools.workstation_tools import (
    ListWorkstationsTool,
    WorkstationJobStatusTool,
    WorkstationRunTool,
    WorkstationStatusTool,
    WorkstationSubmitJobTool,
    WorkstationTransferTool,
)
from .tools.subagent_tool import InvokeSubagentTool
from .tools.ui_tools import (
    AddCalendarEventTool,
    AskQuestionTool,
    ComposeChatMessageTool,
    ComposeMailTool,
    OpenAppTool,
    OpenFileTool,
    RequestSecretTool,
    RunInTerminalTool,
    SetAlarmTool,
    SetTimerTool,
    ShowArtifactTool,
    ShowDocumentTool,
    ShowMapTool,
    UpdateOpenAppTool,
    UpdateStepsTool,
)
from .tools.user_profile_tools import GetUserProfileTool, UpdateUserInfoTool, UpdateUserProfileTool
from . import (
    approvals,
    background_tasks,
    checkpoints,
    commands_hooks,
    email_client,
    experience,
    google_oauth,
    mcp_client,
    memory,
    mobile_bridge,
    pending_injections,
    plugins,
    schedules,
    telegram_client,
    thread_titles,
    user_profile,
    whatsapp_client,
    workspace_context,
)
from .browser_routes import router as browser_router
from .contact_profiles_routes import router as contact_profiles_router
from .devices_routes import router as devices_router
from .experience_routes import router as experience_router
from .identity import CurrentUser, current_login_token
from .email_routes import router as email_router
from .google_oauth_routes import router as google_oauth_router
from .expenses_routes import router as expenses_router
from .mcp_routes import router as mcp_router
from .mcp_store import McpServerConfig
from .plugins_routes import router as plugins_router
from .media_routes import router as media_router
from .memory_routes import router as memory_router
from .mobile_routes import router as mobile_router
from .tasks_routes import router as tasks_router
from .notes_routes import router as notes_router
from .pc_routes import router as pc_router
from .smarthome_routes import router as smarthome_router
from .telegram_routes import router as telegram_router
from .user_profile_routes import router as user_profile_router
from .robots_routes import router as robots_router
from .cars_routes import router as cars_router
from .drones_routes import router as drones_router
from .boats_routes import router as boats_router
from .cast_routes import router as cast_router
from .schedules_routes import router as schedules_router
from .workstations_routes import router as workstations_router
from .whatsapp_routes import router as whatsapp_router

_MAX_READ_BYTES = 2_000_000

def _warm_up_speech() -> None:
    from . import speech

    try:
        speech.warm_up()
    except Exception:  # noqa: BLE001 - voice input still works; it just loads on first use
        pass


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    # Load Whisper in the background so the first voice input doesn't wait for it.
    # Skip eager warm-up in frozen PyInstaller builds where ctranslate2 can AV on startup.
    if not getattr(sys, "frozen", False):
        threading.Thread(target=_warm_up_speech, name="whisper-warm-up", daemon=True).start()
    scheduler = asyncio.create_task(schedules.runner())  # scheduled & proactive tasks
    yield
    scheduler.cancel()
    mobile_bridge.bridge.shutdown()
    stop_all_managed_apps()
    await mcp_client.manager.shutdown_all()


app = FastAPI(title="xone-agent", version="0.1.0", lifespan=_lifespan)

# Every request needs the desktop app's per-launch token (see access.py). Added
# before CORS so CORS ends up outermost: preflights get answered, and 401s still
# carry CORS headers the renderer can read.
app.add_middleware(AgentTokenMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
)
for _router in (
    browser_router,
    contact_profiles_router,
    devices_router,
    experience_router,
    memory_router,
    mobile_router,
    mcp_router,
    telegram_router,
    whatsapp_router,
    tasks_router,
    notes_router,
    pc_router,
    expenses_router,
    email_router,
    google_oauth_router,
    media_router,
    smarthome_router,
    user_profile_router,
    workstations_router,
    robots_router,
    cars_router,
    drones_router,
    boats_router,
    cast_router,
    schedules_router,
    plugins_router,
):
    app.include_router(_router)


class ChatImage(BaseModel):
    data_base64: str
    mime_type: str = "image/png"
    name: str = ""


class ChatMessage(BaseModel):
    role: str
    content: str
    images: list[ChatImage] = []


class OpenAppContext(BaseModel):
    tab_id: str
    app: str
    label: str = ""
    active: bool = False
    file_path: str | None = None
    content: str | None = None


class ChatRequest(BaseModel):
    provider: str = "ollama"
    model: str | None = None
    history: list[ChatMessage] = []
    message: str
    images: list[ChatImage] = []
    open_apps: list[OpenAppContext] = []
    cwd: str | None = None
    approval_mode: str = "auto"
    plan_mode: bool = False
    thread_id: str = "default"
    # Voice mode: the reply is spoken aloud, so it should sound like speech (see agent.py).
    voice: bool = False


class ApproveToolRequest(BaseModel):
    approval_id: str
    approved: bool
    always: bool = False
    thread_id: str = "default"
    tool_name: str = ""


class AnswerQuestionRequest(BaseModel):
    question_id: str
    answers: dict[str, Any]


class SubmitSecretRequest(BaseModel):
    request_id: str
    value: str | None = None  # None/omitted = the user declined or closed the prompt


class RevertCheckpointRequest(BaseModel):
    checkpoint_id: str


class InjectPromptRequest(BaseModel):
    thread_id: str = "default"
    message: str


class TitleRequest(BaseModel):
    provider: str = "ollama"
    model: str | None = None
    user_message: str
    assistant_message: str = ""


class ApiKeyRequest(BaseModel):
    provider: str
    api_key: str


class ProviderUrlRequest(BaseModel):
    provider: str
    base_url: str


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/providers")
async def providers() -> list[dict]:
    return [asdict(p) for p in list_providers()]


@app.get("/providers/ollama/models")
async def ollama_models() -> dict:
    base_url = get_ollama_base_url()
    try:
        models = await list_ollama_models(base_url=base_url)
        return {"available": True, "models": models, "base_url": base_url}
    except Exception:  # noqa: BLE001
        return {"available": False, "models": [], "base_url": base_url}


class OllamaPullRequest(BaseModel):
    model: str


@app.post("/providers/ollama/pull")
async def ollama_pull(req: OllamaPullRequest) -> dict[str, Any]:
    import httpx

    model = req.model.strip()
    if not model:
        raise HTTPException(status_code=400, detail="Model name is required.")
    base_url = get_ollama_base_url().rstrip("/")
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(None, connect=10.0)) as client:
            resp = await client.post(f"{base_url}/api/pull", json={"name": model, "stream": False})
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not reach Ollama: {exc}") from exc
    if resp.status_code >= 400:
        raise HTTPException(status_code=502, detail=resp.text or f"Ollama pull failed ({resp.status_code})")
    return {"status": "installed", "model": model}


@app.post("/settings/api-key")
async def save_api_key(req: ApiKeyRequest) -> dict[str, str]:
    set_api_key(req.provider, req.api_key)
    return {"status": "saved"}


@app.delete("/settings/api-key/{provider}")
async def delete_api_key(provider: str) -> dict[str, str]:
    clear_api_key(provider)
    return {"status": "cleared"}


@app.get("/settings/api-key/{provider}/status")
async def api_key_status(provider: str) -> dict[str, bool]:
    return {"configured": get_api_key(provider) is not None}


@app.get("/settings/provider-url/{provider}")
async def get_provider_url(provider: str) -> dict[str, str | None]:
    return {"base_url": get_base_url(provider)}


@app.post("/settings/provider-url")
async def save_provider_url(req: ProviderUrlRequest) -> dict[str, str]:
    set_base_url(req.provider, req.base_url)
    return {"status": "saved"}


def _event_to_sse(event) -> str:
    payload = {"event_type": type(event).__name__, **asdict(event)}
    return f"data: {json.dumps(payload)}\n\n"


def _resolve_cwd(cwd: str | None) -> str:
    default_dir = Path.home() / "XMANDE"
    target = Path(cwd) if cwd else default_dir
    if target == default_dir:
        default_dir.mkdir(parents=True, exist_ok=True)
    return str(target)


def _email_and_drive_tools(user_id: int) -> list[Tool]:
    """Email tools need at least one connected email account (any provider); Drive tools
    need at least one connected Google account — independent checks, since a user can have
    one without the other (e.g. a Yahoo-only account has no Drive access to offer)."""
    tools: list[Tool] = []
    if email_client.list_accounts(user_id):
        tools += [ReadEmailTool(user_id=user_id), ComposeEmailTool()]
    if google_oauth.list_accounts(user_id):
        tools += [GdriveListFilesTool(user_id=user_id), GdriveReadFileTool(user_id=user_id)]
    return tools


async def _stream_response(req: ChatRequest, user_id: int, login_token: str) -> AsyncIterator[str]:
    try:
        provider = create_provider(req.provider, model=req.model)
        if hasattr(provider, "set_auth_token"):
            provider.set_auth_token(login_token)
    except Exception as exc:  # noqa: BLE001
        yield f"data: {json.dumps({'event_type': 'Done', 'stop_reason': 'error', 'error': str(exc)})}\n\n"
        return

    resolved_cwd = _resolve_cwd(req.cwd)
    session_key = f"u{user_id}:{req.thread_id}"
    cp = checkpoints.create_checkpoint(req.thread_id)
    expanded_msg, cmd_flags = commands_hooks.expand_slash_command(req.message, req.cwd)
    effective_plan_mode = req.plan_mode or bool(cmd_flags.get("force_plan"))

    tools: list[Tool] = [
        BashTool(cwd=resolved_cwd, session_key=session_key),
        RunPythonInlineTool(cwd=resolved_cwd, session_key=session_key),
        WaitBackgroundTasksTool(),
        ListBackgroundTasksTool(session_key=session_key),
        CancelBackgroundTaskTool(),
        ReadFileTool(cwd=resolved_cwd),
        WriteFileTool(cwd=resolved_cwd, checkpoint_id=cp.checkpoint_id, session_key=session_key, enforce_boundary=True),
        EditFileTool(cwd=resolved_cwd, checkpoint_id=cp.checkpoint_id, session_key=session_key, enforce_boundary=True),
        RevertLastEditTool(thread_id=req.thread_id),
        GlobFilesTool(cwd=resolved_cwd),
        GrepSearchTool(cwd=resolved_cwd),
        LocateExternalContextTool(cwd=resolved_cwd),
        LaunchAppTool(cwd=resolved_cwd),
        AppLogsTool(),
        VerifyHttpEndpointTool(),
        InspectGuiWindowTool(),
        StopAppTool(),
        ShowMapTool(),
        ShowDocumentTool(),
        ShowArtifactTool(),
        UpdateOpenAppTool(),
        UpdateStepsTool(),
        AskQuestionTool(),
        RequestSecretTool(),
        OpenAppTool(),
        OpenFileTool(),
        RunInTerminalTool(),
        AddCalendarEventTool(),
        SetAlarmTool(),
        SetTimerTool(),
        ComposeMailTool(),
        ComposeChatMessageTool(),
        ComposeTelegramMessageTool(),
        ReadDocumentTool(cwd=resolved_cwd),
        OcrImageTool(cwd=resolved_cwd),
        ViewImageTool(provider=provider, cwd=resolved_cwd),
        WebSearchTool(),
        FetchUrlTool(),
        WeatherTool(),
        ReadPageTool(user_id=user_id),
        ListFormFieldsTool(user_id=user_id),
        FillFormTool(user_id=user_id),
        OpenPageTool(user_id=user_id),
        FormNextPageTool(user_id=user_id),
        AddTaskTool(user_id=user_id),
        ListTasksTool(user_id=user_id),
        CompleteTaskTool(user_id=user_id),
        AddExpenseTool(user_id=user_id),
        ExpenseSummaryTool(user_id=user_id),
        AddNoteTool(user_id=user_id),
        PcStatusTool(),
        PcControlTool(user_id=user_id),
        PcPowerTool(user_id=user_id),
        SearchNotesTool(user_id=user_id),
        GetPreferredActuatorsTool(),
        ListPrintersTool(),
        ListScannersTool(),
        ScanFromDeviceTool(user_id=user_id),
        PrintDocumentTool(),
        ListAdbDevicesTool(),
        AdbPairMobileTool(user_id=user_id),
        AndroidStatusTool(user_id=user_id),
        AndroidControlTool(user_id=user_id),
        AndroidPowerTool(user_id=user_id),
        BleScanTool(),
        BleListDevicesTool(user_id=user_id),
        BleDeviceCommandTool(user_id=user_id),
        BleDeviceCommandAskTool(user_id=user_id),
        BleReadSensorTool(user_id=user_id),
        BluetoothScanTool(),
        BluetoothPairTool(user_id=user_id),
        BluetoothAudioOutputsTool(),
        BluetoothSetAudioOutputTool(user_id=user_id),
        BluetoothSendFileTool(user_id=user_id),
        CastDevicesTool(user_id=user_id),
        CastToTvTool(user_id=user_id, cwd=resolved_cwd),
        CastControlTool(user_id=user_id),
        CastStatusTool(user_id=user_id),
        ScheduleTaskTool(user_id=user_id, provider=req.provider, model=req.model),
        ListSchedulesTool(user_id=user_id),
        CancelScheduleTool(user_id=user_id),
        ListSerialPortsTool(),
        SerialSendTool(),
        SerialListDevicesTool(user_id=user_id),
        SerialDeviceCommandTool(user_id=user_id),
        SerialDeviceCommandAskTool(user_id=user_id),
        ListWorkstationsTool(user_id=user_id),
        WorkstationStatusTool(user_id=user_id),
        WorkstationRunTool(user_id=user_id),
        WorkstationTransferTool(user_id=user_id),
        WorkstationSubmitJobTool(user_id=user_id),
        WorkstationJobStatusTool(user_id=user_id),
        SmartHomeListDevicesTool(user_id=user_id),
        SmartHomeGetStateTool(user_id=user_id),
        SmartHomeControlTool(user_id=user_id),
        MqttPublishTool(user_id=user_id),
        MqttListDevicesTool(user_id=user_id),
        MqttDeviceCommandTool(user_id=user_id),
        MqttDeviceCommandAskTool(user_id=user_id),
    ]
    tools += _email_and_drive_tools(user_id)
    if os.environ.get("XONE_EDITION", "pro").lower() != "community":
        tools.append(ReadConversationTool(token=login_token))
        tools.append(AddContactTool())
    tools.append(LookupContactProfileTool(user_id=user_id))
    tools.append(UpsertContactProfileTool())
    tools.append(GetUserProfileTool(user_id=user_id))
    tools.append(UpdateUserProfileTool())
    tools.append(UpdateUserInfoTool(user_id=user_id))
    tools.extend(
        [
            RememberFactTool(cwd=req.cwd),
            RecallMemoriesTool(cwd=req.cwd),
            ForgetMemoryTool(cwd=req.cwd),
            SearchPastConversationsTool(user_id=user_id, cwd=req.cwd),
        ]
    )
    if plugins.is_plugin_enabled("builtin-robots", req.cwd):
        tools.extend([RobotListTool(user_id=user_id), RobotActionTool(user_id=user_id), RobotStopTool(user_id=user_id)])
    if plugins.is_plugin_enabled("builtin-cars", req.cwd):
        tools.extend([CarStatusTool(user_id=user_id), CarActionTool(user_id=user_id), CarActionAskTool(user_id=user_id)])
    if plugins.is_plugin_enabled("builtin-drones", req.cwd):
        tools.extend([DroneStatusTool(user_id=user_id), DroneFlyTool(user_id=user_id), DroneLandTool(user_id=user_id)])
    if plugins.is_plugin_enabled("builtin-boats", req.cwd):
        tools.extend([BoatStatusTool(user_id=user_id), BoatMoveTool(user_id=user_id), BoatStopTool(user_id=user_id)])
    if telegram_client.is_logged_in(user_id=user_id):
        tools.append(ReadTelegramTool(user_id=user_id))
    if plugins.is_plugin_enabled("builtin-whatsapp", req.cwd):
        tools.append(ComposeWhatsAppMessageTool())
        if whatsapp_client.has_credentials(user_id):
            tools.append(ReadWhatsAppTool(user_id=user_id))
    plugin_mcp_servers = [
        McpServerConfig(
            id=srv_id,
            name=str(cfg.get("name") or srv_id),
            transport="http" if cfg.get("url") else "stdio",
            enabled=True,
            command=str(cfg.get("command") or ""),
            args=[str(a) for a in cfg.get("args", [])] if isinstance(cfg.get("args"), list) else [],
            env={str(k): str(v) for k, v in cfg.get("env", {}).items()} if isinstance(cfg.get("env"), dict) else {},
            url=str(cfg.get("url") or ""),
            headers={str(k): str(v) for k, v in cfg.get("headers", {}).items()} if isinstance(cfg.get("headers"), dict) else {},
        )
        for srv_id, cfg in plugins.active_plugin_mcp_configs(req.cwd).items()
    ]
    tools.extend(await build_mcp_tools(user_id=user_id, extra_servers=plugin_mcp_servers))
    tools.append(InvokeSubagentTool(provider=provider, tools=list(tools), session_key=session_key))
    exp_block = experience.format_experience_prompt_block()
    user_block = user_profile.format_user_profile_prompt_block(user_id)
    mem_block = memory.format_memory_prompt_block(req.cwd)
    ws_block = workspace_context.build_workspace_context_block(req.cwd)
    plugin_prompts = plugins.active_plugin_prompts(req.cwd)
    plugin_block = (
        "=== ACTIVE PLUGINS ===\n"
        + "\n\n".join(
            f"[Plugin: {p['plugin_name']} | {p['skill']}]\n{p['content']}"
            for p in plugin_prompts
        )
        if plugin_prompts
        else ""
    )
    app_ctx_lines: list[str] = []
    for oa in req.open_apps:
        header = f"- [{'ACTIVE' if oa.active else 'open'}] {oa.label or oa.app} (app={oa.app}, tab_id={oa.tab_id}, file={oa.file_path or 'unsaved draft'})"
        app_ctx_lines.append(header)
        if oa.content:
            app_ctx_lines.append(f"  Content:\n```\n{oa.content}\n```")
    app_ctx_block = "=== OPEN APP-IN CONTEXT ===\n" + "\n".join(app_ctx_lines) if app_ctx_lines else ""

    parts = [DEFAULT_SYSTEM_PROMPT]
    if user_block:
        parts.append(user_block)
    if exp_block:
        parts.append(exp_block)
    if mem_block:
        parts.append(mem_block)
    if ws_block:
        parts.append(ws_block)
    if plugin_block:
        parts.append(plugin_block)
    if app_ctx_block:
        parts.append(app_ctx_block)
    if effective_plan_mode:
        _plan_blocked = {"write_file", "edit_file", "launch_app", "stop_app"}
        tools = [t for t in tools if t.name not in _plan_blocked]
        parts.append(
            "PLAN MODE ACTIVE: Explore the codebase read-only, ask clarifying questions with "
            "ask_question if needed, and output a clear step-by-step plan (using update_steps or "
            "show_document) WITHOUT modifying files."
        )
    if req.voice:
        parts.append(VOICE_MODE_PROMPT)
    system = "\n\n".join(parts) if (user_block or exp_block or mem_block or ws_block or plugin_block or app_ctx_block or effective_plan_mode or req.voice) else None
    agent = Agent(provider=provider, tools=tools, system=system)
    if hasattr(agent, "configure_session"):
        agent.configure_session(
            cwd=resolved_cwd,
            approval_mode=req.approval_mode,
            session_key=f"u{user_id}:{req.thread_id}",
            checkpoint_id=cp.checkpoint_id,
        )
    raw_history = [
        Message(
            role=m.role,
            content=m.content,
            images=[
                ImageAttachment(data_base64=img.data_base64, mime_type=img.mime_type, name=img.name)
                for img in m.images
            ],
        )
        for m in req.history
    ]
    history = (
        memory.compact_history(raw_history, max_messages=4)
        if cmd_flags.get("force_compact")
        else memory.compact_history(raw_history)
    )
    mention_block, mention_images = workspace_context.resolve_prompt_mentions(expanded_msg, req.cwd)
    effective_message = f"{expanded_msg}\n\n{mention_block}" if mention_block else expanded_msg
    req_images = [
        ImageAttachment(data_base64=img.data_base64, mime_type=img.mime_type, name=img.name)
        for img in req.images
    ] + mention_images
    try:
        agen = agent.run(history, effective_message, images=req_images).__aiter__()
        while True:
            try:
                next_task = asyncio.create_task(agen.__anext__())
                while not next_task.done():
                    done_set, _ = await asyncio.wait({next_task}, timeout=15.0)
                    if not done_set:
                        yield ": keepalive\n\n"
                event = next_task.result()
                yield _event_to_sse(event)
            except StopAsyncIteration:
                break
        ctx_chars = sum(len(m.content) for m in history) + len(effective_message)
        yield _event_to_sse(UsageEvent(context_chars=ctx_chars))
    except Exception as exc:  # noqa: BLE001
        yield f"data: {json.dumps({'event_type': 'Done', 'stop_reason': 'error', 'error': str(exc)})}\n\n"


@app.post("/chat")
async def chat(req: ChatRequest, user_id: CurrentUser, request: Request) -> StreamingResponse:
    # user_id comes from the request's verified XMANDE login token (identity.py), so the
    # Assistant only ever sees the signed-in user's own Telegram, email, tasks and expenses.
    login_token = current_login_token(request) or ""  # present: CurrentUser just verified it
    return StreamingResponse(_stream_response(req, user_id, login_token), media_type="text/event-stream")


@app.post("/chat/approve")
async def chat_approve(req: ApproveToolRequest, user_id: CurrentUser) -> dict[str, bool]:
    ok = approvals.resolve_approval(
        req.approval_id,
        approved=req.approved,
        always=req.always,
        session_key=f"u{user_id}:{req.thread_id}",
        tool_name=req.tool_name,
    )
    return {"ok": ok}


@app.post("/chat/answer")
async def chat_answer(req: AnswerQuestionRequest, _user_id: CurrentUser) -> dict[str, bool]:
    return {"ok": approvals.resolve_question(req.question_id, req.answers)}


@app.post("/chat/secret")
async def submit_secret(req: SubmitSecretRequest, _user_id: CurrentUser) -> dict[str, bool]:
    """Delivers a secret typed into request_secret's masked field. Never logged by this route,
    never added to any chat history, and resolve_secret drops its own reference once called —
    the only place the value goes next is straight into whatever agent.py's request_secret
    handling does with it (store_api_key / write to a task's stdin), then it's discarded."""
    return {"ok": approvals.resolve_secret(req.request_id, req.value)}


@app.post("/chat/inject")
async def chat_inject(req: InjectPromptRequest, user_id: CurrentUser) -> dict[str, bool]:
    """Drop a follow-up message into a thread's currently-running turn, if any — picked up
    between tool-execution rounds (see agent.py/pending_injections.py) so the model can react
    without the desktop app having to wait for the in-progress turn to finish first. Harmless
    to call when nothing is running: the message just sits until the next turn's first drain,
    same as the desktop app's own local queue already does as a fallback."""
    pending_injections.enqueue(f"u{user_id}:{req.thread_id}", req.message)
    return {"ok": True}


@app.get("/chat/background_tasks")
async def list_running_background_tasks(thread_id: str, user_id: CurrentUser) -> dict[str, Any]:
    """Running background tasks for a thread (an MD simulation, a long build, ...), so the
    desktop app can show a persistent 'still running' indicator even when no chat turn is
    currently streaming — the user can keep chatting or check progress without it disappearing
    the moment the turn that started it ends. Polled, not pushed over the chat SSE stream."""
    tasks = background_tasks.list_tasks(session_key=f"u{user_id}:{thread_id}", include_completed=False)
    return {"tasks": [t.to_dict(snippet_only=True) for t in tasks]}


@app.post("/checkpoints/revert")
async def revert_checkpoint_route(req: RevertCheckpointRequest, _user_id: CurrentUser) -> dict[str, Any]:
    reverted = checkpoints.revert_checkpoint(req.checkpoint_id)
    return {"reverted": reverted}


@app.get("/commands")
async def get_commands(cwd: str | None = None) -> dict[str, list[dict[str, str]]]:
    return {"commands": commands_hooks.list_slash_commands(cwd)}


@app.post("/title")
async def generate_title(req: TitleRequest, request: Request) -> dict[str, str]:
    """A short (2-5 word) topic title in the user's language, or "" when there's no topic yet
    (a greeting) — the desktop then tries again on a later turn. See thread_titles.py."""
    try:
        provider = create_provider(req.provider, model=req.model)
        tok = current_login_token(request) or ""
        if hasattr(provider, "set_auth_token") and tok:
            provider.set_auth_token(tok)
        prompt = thread_titles.build_prompt(req.user_message, req.assistant_message)
        chunks: list[str] = []
        async for event in provider.stream_chat([Message(role="user", content=prompt)], [], system=None):
            if hasattr(event, "text") and isinstance(event.text, str):
                chunks.append(event.text)
        return {"title": thread_titles.clean("".join(chunks))}
    except Exception:  # noqa: BLE001 - no title is fine: the thread keeps its current one
        return {"title": ""}


class ExecRequest(BaseModel):
    command: str
    timeout_s: int = 30
    cwd: str | None = None
    shell: str | None = None


@app.get("/exec/shells")
def get_available_shells() -> dict[str, object]:
    """Report which Terminal shells are available on this host."""
    wsl_available = sys.platform == "win32" and shutil.which("wsl.exe") is not None
    return {"platform": sys.platform, "wsl_available": wsl_available}


@app.post("/exec")
async def exec_command(req: ExecRequest) -> dict:
    """Non-interactive command execution for the Terminal app (not routed through the LLM)."""
    use_shell: str | None = None
    if sys.platform == "win32":
        use_shell = req.shell if req.shell in ("powershell", "wsl") else "powershell"
    resolved_cwd = (
        req.cwd
        if use_shell == "wsl" and req.cwd and (req.cwd.startswith("/") or req.cwd == "~")
        else _resolve_cwd(req.cwd)
    )
    return await run_shell(
        req.command,
        timeout_s=req.timeout_s,
        cwd=resolved_cwd,
        shell=use_shell,
    )


class FsEntry(BaseModel):
    name: str
    path: str
    is_dir: bool
    size: int
    modified_at: float


@app.get("/fs/list")
async def fs_list(path: str | None = None) -> dict:
    target = Path(path) if path else Path.home()
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail=f"Not a directory: {target}")

    entries = []
    for child in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
        try:
            stat = child.stat()
        except OSError:
            continue
        entries.append(
            FsEntry(
                name=child.name,
                path=str(child),
                is_dir=child.is_dir(),
                size=stat.st_size,
                modified_at=stat.st_mtime,
            )
        )
    parent = str(target.parent) if target.parent != target else None
    return {"path": str(target), "parent": parent, "entries": [e.model_dump() for e in entries]}


def _volume_label(drive_root: str) -> str | None:
    if sys.platform != "win32":
        return None
    try:
        buf = ctypes.create_unicode_buffer(261)
        ok = ctypes.windll.kernel32.GetVolumeInformationW(  # type: ignore[attr-defined]
            drive_root, buf, ctypes.sizeof(buf), None, None, None, None, 0
        )
        return buf.value if ok and buf.value else None
    except OSError:
        return None


@app.get("/fs/drives")
async def fs_drives() -> list[dict]:
    if sys.platform != "win32":
        return [{"name": "/", "path": "/"}]

    drives = []
    for letter in string.ascii_uppercase:
        drive_root = f"{letter}:\\"
        if Path(drive_root).exists():
            label = _volume_label(drive_root)
            name = f"{label} ({letter}:)" if label else f"Local Disk ({letter}:)"
            drives.append({"name": name, "path": drive_root})
    return drives


@app.get("/fs/read")
async def fs_read(path: str, encoding: str = "utf-8") -> dict:
    file_path = Path(path)
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    if file_path.stat().st_size > _MAX_READ_BYTES:
        raise HTTPException(status_code=413, detail="File too large to open here")
    if encoding == "base64":
        content = base64.b64encode(file_path.read_bytes()).decode("ascii")
    else:
        content = file_path.read_text(encoding="utf-8", errors="replace")
    return {"path": str(file_path), "content": content}


@app.get("/fs/file")
async def fs_file(path: str) -> FileResponse:
    """The raw file, streamed (no size cap) — for <img>/<video> sources such as the Photos app,
    which can't load file:// URLs from the dev server's http:// page."""
    target = Path(path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(target)


class FsWriteRequest(BaseModel):
    path: str
    content: str
    encoding: str = "utf-8"


@app.post("/fs/write")
async def fs_write(req: FsWriteRequest) -> dict:
    file_path = Path(req.path)
    if req.encoding == "base64":
        file_path.write_bytes(base64.b64decode(req.content))
    else:
        file_path.write_text(req.content, encoding="utf-8")
    return {"status": "saved"}


@app.delete("/fs/item")
async def fs_delete(path: str) -> dict:
    target = Path(path)
    if target.parent == target or not target.exists():
        raise HTTPException(status_code=400, detail=f"Refusing to delete: {target}")
    if target.is_dir():
        shutil.rmtree(target)
    else:
        target.unlink()
    return {"status": "deleted"}


class OfficeImportRequest(BaseModel):
    path: str


@app.post("/documents/import-markdown")
async def import_office_markdown(req: OfficeImportRequest) -> dict:
    from .documents import UnsupportedDocument, office_to_markdown

    target = Path(req.path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail=f"File not found: {target}")
    try:
        return {"markdown": await asyncio.to_thread(office_to_markdown, target)}
    except UnsupportedDocument as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/documents/import-pdf")
async def import_office_pdf(req: OfficeImportRequest) -> dict:
    from .documents import UnsupportedDocument, office_to_pdf_or_html

    target = Path(req.path)
    if not target.is_file():
        raise HTTPException(status_code=404, detail=f"File not found: {target}")
    try:
        return await asyncio.to_thread(office_to_pdf_or_html, target)
    except UnsupportedDocument as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def main() -> None:
    import logging

    import uvicorn

    logging.getLogger("uvicorn.access").addFilter(RedactTokenFilter())
    port = int(os.environ.get("XONE_AGENT_PORT") or "8765")
    uvicorn.run(app, host="127.0.0.1", port=port)


if __name__ == "__main__":
    main()
