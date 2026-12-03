# XMANDE Roadmap

## Done

### Core Platform & Packaging
- Monorepo scaffold (`agent-core`, `server`, `desktop`).
- Per-launch local auth (`AgentTokenMiddleware`) and `<webview>` sandboxing in
  Electron.
- Windows packaging pipeline (`scripts/build-backends.mjs` + `electron-builder`
  NSIS installer).

### `agent-core` (`xone_agent`)
- Provider abstraction (`LLMProvider`) + **18 built-in providers** (`ollama`,
  `lmstudio`, `custom` OpenAI-compatible, `anthropic`, `openai`, `gemini`,
  `deepseek`, `openrouter`, `groq`, `xai`, `mistral`, `together`, `fireworks`,
  `cerebras`, `deepinfra`, `perplexity`, `moonshot`, `zhipu`).
- Rich coding & personal assistant tool suite:
  - Dedicated code tools: `read_file`, `write_file`, `edit_file`, `glob_files`,
    `grep_search`, `locate_external_context`, streaming `bash` (with
    `background=true`), `invoke_subagent` (foreground & background), and
    `wait_background_tasks` / `list_background_tasks` / `cancel_background_task`
    with auto-notification to the agent loop.
  - App launch & verification: `launch_app`, `app_logs`,
    `verify_http_endpoint`, `inspect_gui_window` (window bounds + screenshot +
    OCR), and `stop_app`.
  - Multimodal vision & documents: `view_image` (images & visual PDF pages),
    `read_document`, `ocr_image` (`pypdf`, `python-docx`, `openpyxl`,
    `python-pptx`, `rapidocr-onnxruntime`), plus pasted (`Ctrl+V`) and
    drag-and-dropped images/files in chat.
  - Persistent memory & workspace context: Global & Workspace `XMANDE.md` /
    `CLAUDE.md` instructions, topic memories (`remember_fact` /
    `recall_memories` / `forget_memory`), cross-thread search
    (`search_past_conversations`), auto-compaction, Git/stack/tree workspace
    context builder, and `@path` auto-resolution.
  - Safety, planning & workflow UX: Manual approval gating, per-turn file
    checkpoints with diff preview & undo/revert, Plan mode, `ask_question`,
    `update_steps` live checklist, slash commands (`/compact`, `/plan`,
    `/review`, `/clear`, `.xone/commands/*.md`, `.claude/commands/*.md`),
    `pre_tool`/`post_tool` hooks, Extended Thinking blocks, token/context usage
    meter, and versioned interactive HTML/SVG/code artifacts (`show_artifact`).
  - Productivity & connectors: local Whisper STT + Piper TTS, web search/fetch,
    browser form/page automation, MCP connectors, Email, Telegram, Tasks,
    Notes, Expenses, and UI app-handoff tools.
- **Hardware & Remote Actuators**:
  - Printers (`Win32_Printer` + Electron `webContents.print`) and WIA hardware
    scanners / All-in-One printer-scanners (`WIA.DeviceManager`).
  - Mobile (HP) Companion over Wi-Fi/LAN QR pairing (`mobile_bridge.py`) and
    Android USB cable via `adb reverse` (`usb_bridge.py`).
  - USB Serial (`COM`) port discovery & command sending (`usb_bridge.py`).
  - Remote Workstations (`workstations.py` + `worker_daemon.py`): parallel
    SSH/SCP execution (Linux & Windows) and standalone Remote Worker Daemon for
    asynchronous background jobs, logs, cancellation, and artifact downloads.
  - Smart Home (`smarthome.py`, `smarthome_routes.py`): Home Assistant REST API
    & pure-Python MQTT 3.1.1 broker integration for IoT/smart-home actuators.

### `server` (`xone_server`)
- Phone-number + OTP accounts (passwordless, `dev_otp` for local/dev),
  contacts, 1:1 realtime WebSocket chat, async XMANDE Mail, WebRTC call
  signaling, and optional Telegram bot polling.

### `desktop`
- Electron + React + TypeScript shell with **30 integrated `AppTab` views**
  (Assistant with voice mode, queued text prompts, parallel threads, AI thread
  titling, inline approval/diff/question/checklist/versioned-artifact cards, and
  inline actuator confirmation cards; Chat; Contacts; XMANDE Mail; Email; Call;
  Meeting; Telegram; Terminal with AI execution; Browser; Markdown; Notepad;
  PDF; Slides; Spreadsheet; Image; Photos; Camera; QR Scanner; Document Scanner
  with WIA/HP/Print; Map; Calendar; Clock; Recorder; Media Player; Tasks;
  Expenses; Workstations; Smart Home; Settings with Persistent Memory & Global
  `XMANDE.md` editor), plus multi-tab & grid (up to 4) App-In views with
  fullscreen toggle, Workspace sidebar, Daily Briefing, and Connectors menu.

---

## Upcoming / Next Milestones

### Login-Free / Standalone Local Mode (Anonymous Installation ID)
- **Mekanisme Teknis — Anonymous Installation ID (UUID)**:
  - Apabila XMANDE digunakan tanpa sistem login, aplikasi menghasilkan satu `installation_id` (UUID v4) pada peluncuran pertama dan menyimpannya secara persisten di penyimpanan lokal perangkat (file config di `data_dir()` / `localStorage`).
  - `installation_id` dipakai sebagai scope lokal pengganti `user_id` untuk seluruh state lokal (`threads`, `memories`, `tasks`, `notes`, `workstations`, `mobile_inbox`, dan konfigurasi provider AI) sehingga XMANDE dapat langsung dipakai tanpa akun `xone_server` atau OTP.
  - Tetap mendukung *opt-in* ke akun `xone_server` jika pengguna nantinya ingin mengaktifkan fitur sosial (Message, Contacts, Call, Meeting).

### LLM & Agent Enhancements
- Per-provider model catalog browser & connection test button in Settings.

### Actuators & Connectivity
- Direct Bluetooth Low Energy (BLE) / RFCOMM actuator support (e.g. via `bleak`)
  beyond OS-paired devices.
- Live WebRTC camera streaming from the Mobile Companion (with local TLS/cert
  support) in addition to instant camera/scan/QR capture.

### Chat / Mail / Contacts Completeness
- Group chats (currently 1:1).
- Presence (online/offline), typing indicators, and read receipts.
- XMANDE Mail attachments and search.
- Contacts: block/unblock, profile photos, device address book import.
- Real SMS gateway integration for OTP delivery (replacing `dev_otp`).

### Calling at Scale
- Self-hosted TURN server (`coturn`) for reliable NAT traversal beyond LAN/STUN.
- Group calls via an SFU (e.g. LiveKit or mediasoup) for multi-party meetings.
- Ringing/accept/decline UI and persistent call history.

### Distribution & Updates
- Auto-update and crash/error reporting for the packaged Windows installer.
- Cross-platform packaging targets (macOS / Linux) if needed.
