# XMANDE App User Guide

This guide explains how to use all features of **XMANDE App** (`app-version/`): **Assistant**, **Sidebar**, **Connectors**, **Actuators**, and every built-in **App-in**.

---

## 1. Running XMANDE
1. Launch **XMANDE** from the Start Menu, Desktop shortcut, or [`Launch-XMANDE.bat`](../Launch-XMANDE.bat).
2. On first launch, sign in using your phone number (dev mode displays the OTP code directly on screen) or Telegram if configured.
3. Open **Settings** (⚙️ icon) to choose your LLM provider (local **Ollama / LM Studio** or cloud APIs such as Anthropic, OpenAI, Gemini, DeepSeek, etc.) and enter an API key if needed.

---

## 2. Assistant & Sidebar Workspace
- **Assistant**: Type a command or question in the main panel. Choose **Auto** mode (automatic execution) or **Manual** mode (prompts for confirmation before running sensitive tools). Use the microphone icon for **Voice Mode**.
- **Workspaces & File Tree**: Select an active project folder so Assistant, Terminal, Notepad, and document editors work directly inside that folder.
- **Threads**: Displays recent conversation history (20 threads initially; click **More** to load the next 20). Right-click a thread to *Rename*, *Duplicate*, or *Delete*.
- **Quick Access & This PC**: Quick access to common folders (`Desktop`, `Downloads`, `Documents`, etc.) and local drives.

---

## 3. Connectors
Click **Connectors** in the sidebar to view connected services (the numeric badge shows active connectors):
- **Accounts**:
  - **Email**: Connect Gmail (OAuth) or any IMAP/SMTP account.
  - **Google Drive**: Enabled automatically after Google sign-in in **Email**, allowing Assistant to read Docs, Sheets, Slides, and PDFs.
  - **Telegram**: Connect your Telegram account to read/send messages and import contacts.
  - **WhatsApp**: Connect WhatsApp Business (Meta Cloud API) for LLM-assisted business messaging automation.
  - **Google Chrome**: Dedicated XMANDE Chrome profile for Google login sessions.
- **MCP Servers**: Shows **connected** MCP servers. Click **+ Add / Manage MCP servers** to add or enable MCP servers (`Filesystem`, `Fetch`, `GitHub`, `SQLite`, `Remote server`, `rclone`, or custom) via **Settings**.

---

## 4. Actuators (Devices & Hardware)
Click **Actuators** in the sidebar to see devices Assistant can control, or click **+ Connect a device** to add a new one:
- **This PC**: Control windows, apps, and local commands on this PC.
- **TV & Cast**: Cast/Miracast your display to a network TV or monitor.
- **Cable · USB**: Serial boards (`Arduino`, `ESP32`), Android phones via USB (ADB), and WIA Printers & Scanners.
- **Wi-Fi · Network**: **Home Assistant**, **MQTT** devices, Android phones over Wi-Fi (*Wireless debugging*), and network Printers/Scanners.
- **Bluetooth**: Bluetooth Classic, Bluetooth Serial, and Bluetooth LE (BLE) devices.
- **SSH**: Remote computers/servers (**Workstations**).
- **Robotics & Vehicles**: Robots, Drones, Robot Boats, and My Car.

---

## 5. Built-in Apps (Dock)

### A. Personal Productivity
- **Tasks**: Create to-do lists with due dates and reminders; Assistant can also add, check off, or schedule tasks directly.
- **Calendar**: Manage daily/weekly agendas and events.

### B. Communication
> **Note:** **Message**, **Call**, and **Meeting** can only be used with contacts saved in **Contacts** (XMANDE Contacts).
- **Contacts**:
  - Use **Import from Telegram** to match Telegram contacts with XMANDE users by phone number.
  - Click **+ Contact** in the **Contact Profiles** panel to add/edit full profiles (name, phone, email, Telegram, WhatsApp, preferred channel, and notes for Assistant context).
- **Message**: Pick a contact from the dropdown and click **Open message** for 1:1 messaging.
- **Call**: Pick a contact, click **Join room**, then click **Call** for 1:1 WebRTC voice/video calls.
- **Meeting**: Ensure you have contacts in **Contacts**, enter a room name, and click **Join** for multi-participant video meetings (supports Mute, Camera off, and Share screen). Only saved contacts can join as participants.
- **Email**: Read, search, reply, and manage your Gmail or IMAP/SMTP inbox.
- **Telegram**: Access Telegram chats, groups, and channels directly from XMANDE.
- **WhatsApp**: Manage and automate WhatsApp Business messages via Meta Cloud API.

### C. Office & Documents
- **Notepad**: CodeMirror-based text and code editor with tabs and direct saving to workspace files.
- **Markdown**: Write Markdown documents with live preview and math (KaTeX) support.
- **PDF**: Read PDF/DOCX/PPTX documents and add annotations.
- **Spreadsheet**: Open and edit CSV/TSV/Excel tables with formula support.
- **Document Scanner**:
  - Scan documents with a local WIA scanner (pick scanner → **Scan**), **or**
  - Click **Pair Phone via QR** (same Wi-Fi) / **Connect via USB Cable (ADB)** to capture documents from your phone camera. The QR popup closes automatically once connected.
  - Use **Extract Text (OCR)** or **Save as PDF**.

### D. Photos & Camera Capture
- **Image**: Open, view, and edit images in your workspace.
- **Camera**:
  - The device camera does not turn on automatically when the tab opens. Select a camera from the dropdown and click **Start Camera**, or use **Pair Phone via QR** to take photos from your phone.
  - Click **Capture**, then **Save photo** or **Print**.
- **QR Scanner**:
  - Select a camera and click **Start Camera** to scan QR codes live, or use **Pair Phone via QR** to scan from a phone photo.
  - Scan results appear in **History** with **Copy** and **Open** (for URLs).

### E. Audio
- **Voice Recorder**:
  - Record directly from your PC microphone (**● Record** → **Pause/Resume** → **Stop**), **or**
  - Click **Pair Phone via QR** to record/upload audio from your phone.
  - Once recorded, play it back, save to `.webm` (**Save…**), or transcribe speech to text locally (**Transcribe**).

### F. Tools & Utilities
- **Browser**: Built-in browser inside XMANDE for web research and page automation by Assistant.
- **Terminal**: Run shell commands directly in the active workspace directory.
- **Workstations**:
  1. Add a workstation with **Name**, **Host/IP**, **Port** (`22`), **Username**, and **Identity file** (SSH key) — plus **Worker URL** (`http://<IP>:8770`) & **Worker Token** if running `xone_agent.worker_daemon`.
  2. Once saved, the configuration persists automatically.
  3. Run **Probe**, execute remote commands, transfer files (`upload`/`download`), or ask Assistant (e.g. *"Run MD simulation on workstation"*) to upload, run, and monitor logs automatically.
- **Smart Home**: Control **Home Assistant** and **MQTT** devices from the dashboard or via Assistant commands.
- **Settings**: Configure AI providers, API keys, MCP servers, and server connections.
