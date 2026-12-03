# XMANDE Architecture

XMANDE is a unified desktop application combining a local AI coding & personal
assistant (`xone_agent`), pluggable LLM providers (local and cloud), external
integrations (MCP, Email, Telegram, Browser), physical/remote actuator bridges
(Printers, WIA Scanners, Mobile HP Companion over LAN QR or USB ADB, USB Serial
COM, and SSH / Remote Worker Daemon Workstations), and a self-hostable social
communication backend (`xone_server`).

## Components

```
xone/
  app-version/
    agent-core/   Python — local AI agent engine, tools, actuator bridges & worker daemon
    server/       Python — self-hostable social backend (auth, chat, mail, call signaling)
    desktop/      Electron + React + TypeScript — unified desktop shell & 30 app views
```

### `agent-core` (`xone_agent`)

Local-only. Spawned by the Electron main process (or run standalone) and bound
to `127.0.0.1:8765`. Every request must carry the per-launch secret token
(`AgentTokenMiddleware` in `access.py`) and pass `ALLOWED_ORIGINS` CORS checks
so arbitrary web pages cannot call local endpoints. Provider API keys, base URL
overrides, and Workstation worker tokens are stored in the OS keyring
(`config.py`, with `XONE_<PROVIDER>_API_KEY` / `XONE_<PROVIDER>_BASE_URL` env
var fallbacks) and never cross into `xone_server`.

- **LLM abstraction (`llm/`)**:
  - `llm/base.py` — `LLMProvider.stream_chat()` yields `AgentEvent`s
    (`TextDelta`, `ThinkingDelta`, `ToolCallEvent`, `ToolProgressEvent`,
    `ToolResultEvent`, `ApprovalRequestEvent`, `AskQuestionEvent`,
    `FileDiffEvent`, `UsageEvent`, `Done`) and supports multimodal
    `ImageAttachment`s across Anthropic, OpenAI-compatible, Gemini, and Ollama.
  - `llm/registry.py` — registers **18 built-in providers** + custom endpoint:
    - Local: `ollama` (`ollama_provider.py`), `lmstudio`, `custom` (OpenAI-compatible via `openai_compat.py`)
    - Cloud: `anthropic` (`anthropic_provider.py`), `gemini` (`gemini_provider.py`), `openai` (`openai_provider.py`), `deepseek` (`deepseek_provider.py`), plus OpenAI-compatible presets in `openai_compat.py` (`openrouter`, `groq`, `xai`, `mistral`, `together`, `fireworks`, `cerebras`, `deepinfra`, `perplexity`, `moonshot`, `zhipu`)
- **Tools (`tools/`)**:
  - Shell & files: `bash_tool.py` (streaming stdout/stderr), `file_tools.py`
    (`read_file`, `write_file`, `edit_file`, `glob_files`, `grep_search`,
    `locate_external_context`)
  - Subagents & App verification: `subagent_tool.py` (`invoke_subagent`),
    `app_verify_tools.py` (`launch_app`, `app_logs`, `verify_http_endpoint`,
    `inspect_gui_window`, `stop_app`)
  - Web & browser automation: `web_tools.py`, `browser_tools.py`
  - Documents, Vision & OCR: `document_tools.py` (`read_document`, `ocr_image`,
    `view_image` for images & visual PDF pages using `pypdf`, `python-docx`,
    `openpyxl`, `python-pptx`, `rapidocr-onnxruntime`)
  - Memory & Profile: `memory_tools.py` (`remember_fact`, `recall_memories`,
    `forget_memory`, `search_past_conversations`), `user_profile_tools.py`
  - Communication & connectors: `social_tools.py`, `email_tools.py`,
    `telegram_tools.py`, `mcp_tools.py`
  - Local productivity & UI handoff: `tasks_tools.py`, `notes_tools.py`,
    `expenses_tools.py`, `ui_tools.py` (`show_document`, versioned
    `show_artifact`, `update_steps`, `ask_question`, `open_app`, `open_file`,
    `run_in_terminal`)
  - Hardware & USB actuators (`device_tools.py`): `list_printers`,
    `list_scanners`, `scan_from_device`, `print_document` (UI-confirmed),
    `list_adb_devices`, `adb_pair_mobile`, `list_serial_ports`, `serial_send`
    (UI-confirmed)
  - Remote Workstations (`workstation_tools.py`): `list_workstations`,
    `workstation_status`, `workstation_run` (UI-confirmed), `workstation_transfer`
    (UI-confirmed), `workstation_submit_job` (UI-confirmed), `workstation_job_status`
  - Smart Home (`smarthome_tools.py`): `smarthome_list_devices`,
    `smarthome_get_state`, `smarthome_control` (UI-confirmed), `mqtt_publish`
    (UI-confirmed)
- **Actuator bridges & remote worker**:
  - `devices.py` & `devices_routes.py` — Windows print spooler (`Win32_Printer`),
    WIA hardware/MFP scanners (`WIA.DeviceManager`), and OCR integration.
  - `mobile_bridge.py` & `mobile_routes.py` — isolated ephemeral HTTP server on
    `0.0.0.0` (active only while pairing) with per-session token & QR SVG
    (`segno`) so a smartphone on Wi-Fi/LAN can send Document Scan, Camera, and QR
    captures without accessing `127.0.0.1:8765`.
  - `usb_bridge.py` — Android `adb reverse` USB bridge (pairs `mobile_bridge`
    over USB without Wi-Fi) and Windows `System.IO.Ports.SerialPort` / PnP COM
    port enumeration & write/read.
  - `workstations.py`, `workstations_routes.py`, & `worker_daemon.py` —
    parallel SSH/SCP execution (`ssh`/`scp` with `BatchMode=yes` for Linux &
    Windows) and an optional standalone `xone_agent.worker_daemon` HTTP service
    with Bearer auth for long-running asynchronous background jobs, log tailing,
    cancellation, and artifact downloads.
- **Core Agent Capabilities**:
  - `memory.py` & `memory_routes.py` — Global & Workspace `XMANDE.md` / `CLAUDE.md`
    instructions, topic-based persistent memories, cross-thread search index,
    and automatic history compaction.
  - `workspace_context.py` — automatic workspace snapshot (stack detection,
    Git branch/status/commits, top-level tree), `@path` mention resolver, and
    out-of-workspace search (`search_external_context`).
  - `approvals.py`, `background_tasks.py`, `checkpoints.py`,
    `commands_hooks.py` — interactive Manual approval gating
    (`/chat/approve`), `ask_question` (`/chat/answer`), async background task
    manager (`bash`/`invoke_subagent` `background=true`, `wait_background_tasks`,
    `list_background_tasks`, `cancel_background_task`, auto-notification),
    per-turn file snapshots/diffs/revert (`/checkpoints/revert`), built-in &
    custom slash commands (`/commands`), and `pre_tool`/`post_tool` shell
    hooks.
- **FastAPI server & routes (`server.py` + `*_routes.py`)**:
  - `/chat` (SSE), `/chat/approve`, `/chat/answer`, `/checkpoints/revert`,
    `/commands`, `/exec`, `/fs/*`, `/providers`, API key & provider URL
    settings, plus modular routers: `browser_routes.py`, `contact_profiles_routes.py`,
    `devices_routes.py`, `experience_routes.py`, `memory_routes.py`,
    `mobile_routes.py`, `workstations_routes.py`, `mcp_routes.py`,
    `telegram_routes.py`, `email_routes.py`, `tasks_routes.py`,
    `notes_routes.py`, `expenses_routes.py`, `media_routes.py`,
    `smarthome_routes.py`, `user_profile_routes.py`.
  - Local speech & media: `speech.py` (`faster-whisper` warmed up in background),
    `tts.py` (`piper-tts`), `ocr.py` (`rapidocr-onnxruntime`), `documents.py`.
- **Packaging**: `packaging/xone_agent_entry.py`

### `server` (`xone_server`)

The self-hostable social backend (`:8766`) — the only component designed to be
reachable by other users.

- **Phone/OTP auth (`auth.py`)**: Passwordless phone-number accounts via
  `/auth/request-otp` and `/auth/verify-otp` (JWT-backed). Without an SMS
  gateway configured, `request-otp` returns `dev_otp` directly for local/dev use.
- **Contacts, XMANDE Mail, Realtime Chat, WebRTC Signaling, Telegram Bot**:
  `contacts.py`, `mail.py`, `ws_chat.py`, `ws_call.py`, `telegram_bot.py`.
- **Database (`db.py`)**: SQLAlchemy with lazy per-URL engine caching (SQLite
  default for local dev; PostgreSQL via `docker-compose.yml`).
- **Packaging**: `packaging/xone_server_entry.py`

### `desktop` (Electron + React + TypeScript)

The unified desktop shell (`electron/main.ts`, `src/App.tsx`).

- **Apps (`AppTab` in `src/App.tsx`)**: **30 integrated views** across AI,
  communication, dev tools, documents, media, hardware/remote actuators, and
  utilities: `assistant`, `chat`, `contacts`, `mail` (XMANDE Mail), `email`,
  `calls`, `meeting`, `telegram`, `terminal`, `browser`, `markdown`, `notepad`,
  `pdf`, `slides`, `spreadsheet`, `image`, `photos`, `camera`, `qrscanner`,
  `scanner`, `map`, `calendar`, `clock`, `recorder`, `mediaplayer`, `tasks`,
  `expenses`, `workstations`, `smarthome`, and `settings` — plus `WorkspaceSidebar`,
  `BriefingCard`, and `ConnectorsMenu`.
- **Electron Hardware & Browser Isolation (`electron/main.ts` & `preload.ts`)**:
  - `window.xone.printers` (`getPrintersAsync` & hidden-window `webContents.print`).
  - Embedded `<webview>` pages run with `sandbox: true`, `contextIsolation: true`,
    `nodeIntegration: false`, and `webviewPreload.ts`, never receiving `window.xone`
    or the `agent-core` token. `chromeControl.ts` supports Chrome sign-in flows.
- **Packaging**: `scripts/build-backends.mjs` + `electron-builder` NSIS config in
  `app-version/desktop/package.json`.

## Trust boundaries

- `agent-core` is local-only and trusted at the level of the user's own shell.
  It is protected by `AgentTokenMiddleware` and never sends LLM API keys or
  workstation tokens to `xone_server`.
- `mobile_bridge` exposes only an isolated upload endpoint on an ephemeral port
  gated by a per-session pairing token; paired phones cannot reach `/exec`,
  `/fs/*`, or `/chat`.
- Untrusted web/external content is treated as data only, and high-impact
  actuators (`print_document`, `serial_send`, `workstation_run`,
  `workstation_transfer`, `workstation_submit_job`, outbound messages,
  `fill_form`) require explicit user confirmation in the UI.
