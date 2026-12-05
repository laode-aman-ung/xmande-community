import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import type { AppTab, FileViewerApp } from "../App";
import { IS_PRO_EDITION } from "../lib/edition";
import { DOC_STUDIO_PLAYBOOK, parseDocStudioDirectives } from "../documents/docStudioPlaybook";
import {
  type AgentChatMessage,
  type AuthSession,
  type ChatImageAttachment,
  type DevicePrinterInfo,
  LLM_CONFIG_EVENT,
  type SlashCommandInfo,
  addContact,
  agentApiKeyStatus,
  answerAgentQuestion,
  approveToolCall,
  callSmartHomeService,
  type EmailAccountInfo,
  type BackgroundTaskInfo,
  fetchOllamaModels,
  fetchProviders,
  fetchRunningBackgroundTasks,
  generateThreadTitle,
  injectPrompt,
  submitSecret,
  listDevicePrinters,
  listEmailAccounts,
  listSlashCommands,
  loadLlmConfig,
  printDeviceFile,
  publishMqttMessage,
  revertCheckpoint,
  runOnWorkstation,
  saveLlmConfig,
  sendChatMessageOnce,
  sendEmail,
  sendMail,
  sendSerialData,
  streamAgentChat,
  submitWorkstationJob,
  syncThreadMemory,
  telegramSend,
  transferWorkstationFile,
  whatsappSend,
  updateUserProfile,
  upsertContactProfile,
} from "../lib/api";
import MarkdownText from "../components/MarkdownText";
import { applyOpenAppContentUpdate } from "../lib/appContextBridge";
import { createEvent } from "../lib/calendar";
import { addAlarm, startTimer } from "../lib/clock";
import {
  type ThreadRecord,
  createThread,
  formatRelativeTime,
  getThread,
  listThreads,
  renameThread,
  titleFromText,
  upsertThread,
} from "../lib/threads";
import { requestShare } from "../lib/shareView";
import {
  NO_WORKSPACE_LABEL,
  defaultWorkspacePathFromHome,
  folderNameFromPath,
  isDefaultWorkspacePath,
  savedWorkspacesStorageKey,
} from "../lib/workspace";
import MicButton from "./MicButton";
import VoiceMode from "./VoiceMode";
import type { Workspace } from "../workspace/WorkspaceSidebar";

type AgentMode = "auto" | "manual";
const MODE_STORAGE_KEY = "xone.assistantMode";

const VALID_APPS = new Set<AppTab>([
  "assistant",
  "terminal",
  "browser",
  "markdown",
  "pdf",
  "image",
  "camera",
  "qrscanner",
  "calendar",
  "recorder",
  "scanner",
  "notepad",
  "telegram",
  "tasks",
  "email",
  "spreadsheet",
  "workstations",
  "smarthome",
  "whiteboard",
  "settings",
]);

const VALID_FILE_VIEWERS = new Set<FileViewerApp>(["pdf", "image", "notepad", "markdown", "spreadsheet"]);

interface DocumentWidget {
  kind: "document";
  title: string;
  content: string;
}

interface OpenAppWidget {
  kind: "open_app";
  app: AppTab;
  peer?: string;
}

interface OpenFileWidget {
  kind: "open_file";
  app: FileViewerApp;
  path: string;
}

interface CalendarEventWidget {
  kind: "calendar_event";
  title: string;
  date: string;
  time?: string;
  description?: string;
}

interface AlarmWidget {
  kind: "alarm";
  time: string;
  label?: string;
}

interface TimerWidget {
  kind: "timer";
  minutes: number;
  label?: string;
}

interface SendMailWidget {
  kind: "send_mail";
  to: string;
  subject: string;
  body: string;
}

interface SendChatWidget {
  kind: "send_chat";
  to: string;
  content: string;
}

interface SendTelegramWidget {
  kind: "send_telegram";
  to: string;
  content: string;
}

interface SendWhatsAppWidget {
  kind: "send_whatsapp";
  to: string;
  content: string;
}

interface SendEmailWidget {
  kind: "send_email";
  to: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  account?: string;
}

interface FillFormWidget {
  kind: "fill_form";
  answers: { field: string; value: string }[];
}

interface PrintDocumentWidget {
  kind: "print_document";
  file_path: string;
  printer_name?: string;
}

interface WorkstationRunWidget {
  kind: "workstation_run";
  workstation_id: string;
  workstation_name: string;
  command: string;
  cwd?: string;
}

interface WorkstationTransferWidget {
  kind: "workstation_transfer";
  workstation_id: string;
  workstation_name: string;
  direction: "upload" | "download";
  local_path: string;
  remote_path: string;
}

interface WorkstationSubmitJobWidget {
  kind: "workstation_submit_job";
  workstation_id: string;
  workstation_name: string;
  command: string;
  cwd?: string;
}

interface SerialSendWidget {
  kind: "serial_send";
  port: string;
  data: string;
  baud_rate: number;
}

interface SmartHomeControlWidget {
  kind: "smarthome_control";
  domain: string;
  service: string;
  entity_id: string;
  data: Record<string, unknown>;
}

interface MqttPublishWidget {
  kind: "mqtt_publish";
  topic: string;
  payload: string;
  retain: boolean;
}

interface AddContactWidget {
  kind: "add_contact";
  phone_number: string;
  display_name?: string;
}

interface UpsertContactProfileWidget {
  kind: "upsert_contact_profile";
  display_name: string;
  phone_number?: string;
  xone_username?: string;
  email?: string;
  telegram?: string;
  organization?: string;
  role?: string;
  preferred_channel?: string;
  tags?: string[];
  fields?: Record<string, string>;
  notes?: string;
  last_topic?: string;
}

interface UpdateUserProfileWidget {
  kind: "update_user_profile";
  display_name?: string;
  phone_number?: string;
  email?: string;
  role?: string;
  organization?: string;
  city?: string;
  language?: string;
  preferences?: string[];
  fields?: Record<string, string>;
  notes?: string;
}

interface ArtifactVersion {
  version: number;
  title: string;
  artifactKind: "html" | "svg" | "code";
  content: string;
  language?: string;
}

interface ArtifactWidget {
  kind: "artifact";
  artifactId?: string;
  title: string;
  artifactKind: "html" | "svg" | "code";
  content: string;
  language?: string;
  versions?: ArtifactVersion[];
}

interface ApprovalWidget {
  kind: "approval";
  approvalId: string;
  threadId: string;
  toolName: string;
  arguments: Record<string, unknown>;
}

interface AskQuestionWidget {
  kind: "ask_question";
  questionId: string;
  questions: Array<{ question: string; options: string[]; multi_select?: boolean }>;
}

interface SecretRequestWidget {
  kind: "secret_request";
  requestId: string;
  label: string;
  reason: string;
}

interface FileDiffWidget {
  kind: "file_diff";
  checkpointId: string;
  path: string;
  diff: string;
}

interface StepsWidget {
  kind: "steps";
  steps: Array<{ title: string; status: string }>;
  revisionNote?: string;
}

interface ToolActivityItem {
  callId: string;
  name: string;
  category: "command" | "read" | "edit" | "search_code" | "search_files" | "web" | "other";
  label: string;
  detail?: string;
  status: "running" | "done" | "error";
  startedAt: number;
  finishedAt?: number;
  output?: string;
}

interface ToolActivityWidget {
  kind: "tool_activity";
  items: ToolActivityItem[];
}

type Widget =
  | DocumentWidget
  | ArtifactWidget
  | ApprovalWidget
  | AskQuestionWidget
  | SecretRequestWidget
  | FileDiffWidget
  | StepsWidget
  | ToolActivityWidget
  | OpenAppWidget
  | OpenFileWidget
  | CalendarEventWidget
  | AlarmWidget
  | TimerWidget
  | SendMailWidget
  | SendChatWidget
  | SendTelegramWidget
  | SendWhatsAppWidget
  | SendEmailWidget
  | FillFormWidget
  | PrintDocumentWidget
  | WorkstationRunWidget
  | WorkstationTransferWidget
  | WorkstationSubmitJobWidget
  | SerialSendWidget
  | SmartHomeControlWidget
  | MqttPublishWidget
  | AddContactWidget
  | UpsertContactProfileWidget
  | UpdateUserProfileWidget;

interface DisplayMessage {
  role: "user" | "assistant" | "tool" | "widget";
  text: string;
  thinking?: string;
  verificationWarning?: string;
  images?: ChatImageAttachment[];
  widget?: Widget;
  // True only for a follow-up the user sent mid-task that got injected into this same run
  // (see InjectedPromptEvent). It renders as a normal user bubble, but it is NOT a new turn
  // boundary: the various "current turn" scans below must keep looking past it, or every
  // widget from before the injection (the task plan included) wrongly looks like leftover
  // state from an earlier turn and gets duplicated instead of updated in place.
  isInjected?: boolean;
}

interface ThreadRunState {
  running: boolean;
  isVoice: boolean;
  activeToolName: string | null;
  liveProgress: string;
  abortController: AbortController | null;
  queue: string[];
  messages: DisplayMessage[];
  thread: ThreadRecord;
}

/** Home Assistant actions agent-core applies without a card. Must match LOW_RISK in
 * agent-core's tools/smarthome_tools.py. */
const LOW_RISK_SMARTHOME: Record<string, string[]> = {
  light: ["turn_on", "turn_off", "toggle"],
  fan: ["turn_on", "turn_off", "toggle", "set_percentage", "oscillate", "set_direction"],
  media_player: [
    "turn_on",
    "turn_off",
    "media_play",
    "media_pause",
    "media_play_pause",
    "media_stop",
    "media_next_track",
    "media_previous_track",
    "volume_set",
    "volume_up",
    "volume_down",
    "volume_mute",
    "select_source",
  ],
  scene: ["turn_on"],
};

function isLowRiskSmartHome(domain: string, service: string, entityId: string): boolean {
  return (LOW_RISK_SMARTHOME[domain] ?? []).includes(service) && entityId.startsWith(`${domain}.`);
}

/** Map a UI tool call to an inline widget; safe local actions are applied immediately here. */
function handleUiToolCall(name: string, args: Record<string, unknown>): Widget | null {
  if (name === "show_document" && typeof args.title === "string" && typeof args.content_markdown === "string") {
    return { kind: "document", title: args.title, content: args.content_markdown };
  }
  if (
    name === "show_artifact" &&
    typeof args.title === "string" &&
    (args.kind === "html" || args.kind === "svg" || args.kind === "code") &&
    typeof args.content === "string"
  ) {
    return {
      kind: "artifact",
      artifactId: typeof args.artifact_id === "string" ? args.artifact_id : undefined,
      title: args.title,
      artifactKind: args.kind,
      content: args.content,
      language: typeof args.language === "string" ? args.language : undefined,
      versions: [
        {
          version: 1,
          title: args.title,
          artifactKind: args.kind,
          content: args.content,
          language: typeof args.language === "string" ? args.language : undefined,
        },
      ],
    };
  }
  if (name === "update_steps" && Array.isArray(args.steps)) {
    const steps = args.steps
      .filter((s): s is { title: string; status: string } => Boolean(s && typeof (s as { title?: unknown }).title === "string"))
      .map((s) => ({ title: s.title, status: typeof s.status === "string" ? s.status : "pending" }));
    const revisionNote = typeof args.revision_note === "string" && args.revision_note.trim() ? args.revision_note.trim() : undefined;
    return { kind: "steps", steps, revisionNote };
  }
  if (name === "print_document" && typeof args.file_path === "string") {
    return {
      kind: "print_document",
      file_path: args.file_path,
      printer_name: typeof args.printer_name === "string" && args.printer_name.trim() ? args.printer_name.trim() : undefined,
    };
  }
  if (name === "workstation_run" && typeof args.workstation_id === "string" && typeof args.command === "string") {
    return {
      kind: "workstation_run",
      workstation_id: args.workstation_id,
      workstation_name: typeof args.workstation_name === "string" ? args.workstation_name : args.workstation_id,
      command: args.command,
      cwd: typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : undefined,
    };
  }
  if (
    name === "workstation_transfer" &&
    typeof args.workstation_id === "string" &&
    (args.direction === "upload" || args.direction === "download") &&
    typeof args.local_path === "string" &&
    typeof args.remote_path === "string"
  ) {
    return {
      kind: "workstation_transfer",
      workstation_id: args.workstation_id,
      workstation_name: typeof args.workstation_name === "string" ? args.workstation_name : args.workstation_id,
      direction: args.direction,
      local_path: args.local_path,
      remote_path: args.remote_path,
    };
  }
  if (name === "workstation_submit_job" && typeof args.workstation_id === "string" && typeof args.command === "string") {
    return {
      kind: "workstation_submit_job",
      workstation_id: args.workstation_id,
      workstation_name: typeof args.workstation_name === "string" ? args.workstation_name : args.workstation_id,
      command: args.command,
      cwd: typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : undefined,
    };
  }
  if (name === "serial_send" && typeof args.port === "string" && typeof args.data === "string") {
    return {
      kind: "serial_send",
      port: args.port,
      data: args.data,
      baud_rate: typeof args.baud_rate === "number" ? args.baud_rate : 9600,
    };
  }
  if (
    name === "smarthome_control" &&
    typeof args.domain === "string" &&
    typeof args.service === "string" &&
    typeof args.entity_id === "string" &&
    // Everyday light/fan/media/scene actions run right away in agent-core — no card for those.
    !isLowRiskSmartHome(args.domain, args.service, args.entity_id)
  ) {
    return {
      kind: "smarthome_control",
      domain: args.domain,
      service: args.service,
      entity_id: args.entity_id,
      data: typeof args.data === "object" && args.data !== null ? (args.data as Record<string, unknown>) : {},
    };
  }
  if (name === "mqtt_publish" && typeof args.topic === "string" && typeof args.payload === "string") {
    return {
      kind: "mqtt_publish",
      topic: args.topic,
      payload: args.payload,
      retain: Boolean(args.retain),
    };
  }
  if (name === "add_contact" && typeof args.phone_number === "string") {
    return {
      kind: "add_contact",
      phone_number: args.phone_number,
      display_name: typeof args.display_name === "string" && args.display_name.trim() ? args.display_name.trim() : undefined,
    };
  }
  if (name === "upsert_contact_profile" && typeof args.display_name === "string") {
    return {
      kind: "upsert_contact_profile",
      display_name: args.display_name,
      phone_number: typeof args.phone_number === "string" ? args.phone_number : undefined,
      xone_username: typeof args.xone_username === "string" ? args.xone_username : undefined,
      email: typeof args.email === "string" ? args.email : undefined,
      telegram: typeof args.telegram === "string" ? args.telegram : undefined,
      organization: typeof args.organization === "string" ? args.organization : undefined,
      role: typeof args.role === "string" ? args.role : undefined,
      preferred_channel: typeof args.preferred_channel === "string" ? args.preferred_channel : undefined,
      tags: Array.isArray(args.tags) ? args.tags.map(String) : undefined,
      fields:
        typeof args.fields === "object" && args.fields !== null
          ? Object.fromEntries(Object.entries(args.fields).map(([k, v]) => [k, String(v)]))
          : undefined,
      notes: typeof args.notes === "string" ? args.notes : undefined,
      last_topic: typeof args.last_topic === "string" ? args.last_topic : undefined,
    };
  }
  if (name === "update_user_profile") {
    return {
      kind: "update_user_profile",
      display_name: typeof args.display_name === "string" ? args.display_name : undefined,
      phone_number: typeof args.phone_number === "string" ? args.phone_number : undefined,
      email: typeof args.email === "string" ? args.email : undefined,
      role: typeof args.role === "string" ? args.role : undefined,
      organization: typeof args.organization === "string" ? args.organization : undefined,
      city: typeof args.city === "string" ? args.city : undefined,
      language: typeof args.language === "string" ? args.language : undefined,
      preferences: Array.isArray(args.preferences) ? args.preferences.map(String) : undefined,
      fields:
        typeof args.fields === "object" && args.fields !== null
          ? Object.fromEntries(Object.entries(args.fields).map(([k, v]) => [k, String(v)]))
          : undefined,
      notes: typeof args.notes === "string" ? args.notes : undefined,
    };
  }
  if (name === "open_app" && typeof args.app === "string" && VALID_APPS.has(args.app as AppTab)) {
    return {
      kind: "open_app",
      app: args.app as AppTab,
      peer: typeof args.peer === "string" && args.peer.trim() ? args.peer.trim() : undefined,
    };
  }
  if (
    name === "open_file" &&
    typeof args.app === "string" &&
    VALID_FILE_VIEWERS.has(args.app as FileViewerApp) &&
    typeof args.path === "string"
  ) {
    return { kind: "open_file", app: args.app as FileViewerApp, path: args.path };
  }
  if (name === "add_calendar_event" && typeof args.title === "string" && typeof args.date === "string") {
    const time = typeof args.time === "string" && args.time.trim() ? args.time.trim() : undefined;
    const description = typeof args.description === "string" ? args.description : undefined;
    createEvent({
      title: args.title,
      date: args.date,
      time: time ?? null,
      description: description ?? "",
    });
    return { kind: "calendar_event", title: args.title, date: args.date, time, description };
  }
  if (name === "set_alarm" && typeof args.time === "string") {
    const label = typeof args.label === "string" && args.label.trim() ? args.label.trim() : undefined;
    addAlarm(args.time, label ?? "");
    return { kind: "alarm", time: args.time, label };
  }
  if (name === "set_timer" && typeof args.minutes === "number" && Number.isFinite(args.minutes)) {
    const label = typeof args.label === "string" && args.label.trim() ? args.label.trim() : undefined;
    startTimer(args.minutes, label ?? "");
    return { kind: "timer", minutes: args.minutes, label };
  }
  if (
    name === "send_mail" &&
    typeof args.to === "string" &&
    typeof args.subject === "string" &&
    typeof args.body === "string"
  ) {
    return { kind: "send_mail", to: args.to, subject: args.subject, body: args.body };
  }
  if (name === "send_chat_message" && typeof args.to === "string" && typeof args.content === "string") {
    return { kind: "send_chat", to: args.to, content: args.content };
  }
  if (name === "send_telegram_message" && typeof args.to === "string" && typeof args.content === "string") {
    return { kind: "send_telegram", to: args.to, content: args.content };
  }
  if (name === "send_whatsapp_message" && typeof args.to === "string" && typeof args.content === "string") {
    return { kind: "send_whatsapp", to: args.to, content: args.content };
  }
  if (name === "send_email" && typeof args.to === "string" && typeof args.subject === "string" && typeof args.body === "string") {
    return {
      kind: "send_email",
      to: args.to,
      subject: args.subject,
      body: args.body,
      inReplyTo: typeof args.in_reply_to === "string" && args.in_reply_to ? args.in_reply_to : undefined,
      account: typeof args.account === "string" && args.account ? args.account : undefined,
    };
  }
  if (name === "fill_form" && Array.isArray(args.answers)) {
    const answers = args.answers
      .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object"))
      .map((a) => ({
        field: String(a.field ?? ""),
        value: Array.isArray(a.value) ? a.value.map(String).join(", ") : String(a.value ?? ""),
      }))
      .filter((a) => a.field);
    if (answers.length > 0) {
      return { kind: "fill_form", answers };
    }
  }
  return null;
}

function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const cardContainerStyle: CSSProperties = {
  alignSelf: "flex-start",
  width: "90%",
  maxWidth: 560,
  background: "var(--x-l1)",
  border: "1px solid var(--x-border)",
  borderRadius: 8,
  padding: 12,
  color: "var(--x-text)",
};

const cardInputStyle: CSSProperties = {
  width: "100%",
  boxSizing: "border-box",
  background: "var(--x-l0)",
  color: "var(--x-text)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 4,
  padding: "4px 6px",
  fontSize: 13,
  fontFamily: "inherit",
};

function PrintCard({ widget }: { widget: PrintDocumentWidget }) {
  const [printers, setPrinters] = useState<DevicePrinterInfo[]>([]);
  const [selectedPrinter, setSelectedPrinter] = useState(widget.printer_name ?? "");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    listDevicePrinters()
      .then((list) => {
        setPrinters(list);
        if (!selectedPrinter) {
          const def = list.find((p) => p.is_default) ?? list[0];
          if (def) setSelectedPrinter(def.name);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function doPrint() {
    setBusy(true);
    setStatus(null);
    try {
      const msg = await printDeviceFile(widget.file_path, selectedPrinter || null);
      setStatus(msg);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>Print file:</strong> <code>{widget.file_path}</code>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select value={selectedPrinter} onChange={(e) => setSelectedPrinter(e.target.value)} style={{ maxWidth: 260 }}>
          <option value="">Default printer</option>
          {printers.map((p) => (
            <option key={p.name} value={p.name}>
              {p.name} {p.is_default ? "(default)" : ""}
            </option>
          ))}
        </select>
        <button onClick={() => void doPrint()} disabled={busy}>
          {busy ? "Printing..." : "Print"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}
    </div>
  );
}

function WorkstationRunCard({ widget }: { widget: WorkstationRunWidget }) {
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState<string | null>(null);

  async function execute() {
    setBusy(true);
    try {
      const res = await runOnWorkstation(widget.workstation_id, widget.command, widget.cwd ?? null);
      const body = [res.stdout, res.stderr].filter(Boolean).join("\n--- stderr ---\n");
      setOutput(`Exit ${res.exit_code ?? "timeout"} (${res.duration_s}s)${body ? `\n${body}` : ""}`);
    } catch (err) {
      setOutput(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>Run on {widget.workstation_name}:</strong> <code>{widget.command}</code>
      </div>
      <div>
        <button onClick={() => void execute()} disabled={busy}>
          {busy ? "Running..." : "Run on Workstation"}
        </button>
      </div>
      {output && (
        <pre style={{ margin: 0, padding: 8, borderRadius: 6, background: "var(--x-l0)", fontSize: 12, maxHeight: 200, overflow: "auto", whiteSpace: "pre-wrap" }}>
          {output}
        </pre>
      )}
    </div>
  );
}

function WorkstationTransferCard({ widget }: { widget: WorkstationTransferWidget }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function execute() {
    setBusy(true);
    try {
      const res = await transferWorkstationFile(
        widget.workstation_id,
        widget.direction,
        widget.local_path,
        widget.remote_path,
      );
      setStatus(res.exit_code === 0 ? `Transfer selesai (${res.duration_s}s)` : `Exit ${res.exit_code}: ${res.stderr}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>SCP ({widget.direction}) — {widget.workstation_name}:</strong>{" "}
        <code>{widget.local_path}</code> ↔ <code>{widget.remote_path}</code>
      </div>
      <div>
        <button onClick={() => void execute()} disabled={busy}>
          {busy ? "Transferring..." : "Start Transfer"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}
    </div>
  );
}

function WorkstationSubmitJobCard({ widget }: { widget: WorkstationSubmitJobWidget }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    try {
      const job = await submitWorkstationJob(widget.workstation_id, widget.command, widget.cwd ?? null);
      setStatus(`Job submitted: ${job.id} (${job.status})`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>Background Job on {widget.workstation_name}:</strong> <code>{widget.command}</code>
      </div>
      <div>
        <button onClick={() => void submit()} disabled={busy}>
          {busy ? "Submitting..." : "Submit Background Job"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}
    </div>
  );
}

function SerialSendCard({ widget }: { widget: SerialSendWidget }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  async function sendNow() {
    setBusy(true);
    try {
      const res = await sendSerialData(widget.port, widget.data, widget.baud_rate);
      setResult(res.response ? `Sent. Response: ${res.response}` : `Sent to ${res.port} (${res.baud_rate} baud).`);
    } catch (err) {
      setResult(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>USB Serial ({widget.port} @ {widget.baud_rate}):</strong> <code>{widget.data}</code>
      </div>
      <div>
        <button onClick={() => void sendNow()} disabled={busy}>
          {busy ? "Sending..." : "Send to Serial"}
        </button>
      </div>
      {result && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{result}</div>}
    </div>
  );
}

function SmartHomeControlCard({ widget }: { widget: SmartHomeControlWidget }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function runAction() {
    setBusy(true);
    try {
      await callSmartHomeService(widget.domain, widget.service, widget.entity_id, widget.data);
      setStatus(`Executed ${widget.domain}.${widget.service} on ${widget.entity_id}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>Smart Home:</strong> <code>{widget.domain}.{widget.service}</code> → <code>{widget.entity_id}</code>
      </div>
      <div>
        <button onClick={() => void runAction()} disabled={busy}>
          {busy ? "Executing..." : "Run Smart Home Action"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}
    </div>
  );
}

function MqttPublishCard({ widget }: { widget: MqttPublishWidget }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function publishNow() {
    setBusy(true);
    try {
      const res = await publishMqttMessage(widget.topic, widget.payload, widget.retain);
      setStatus(`Published to ${res.topic}: ${res.payload}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>MQTT Publish:</strong> <code>{widget.topic}</code> → <code>{widget.payload}</code>
      </div>
      <div>
        <button onClick={() => void publishNow()} disabled={busy}>
          {busy ? "Publishing..." : "Publish MQTT"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: "var(--x-success)" }}>{status}</div>}
    </div>
  );
}

function AddContactCard({ widget, token }: { widget: AddContactWidget; token: string }) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [added, setAdded] = useState(false);

  async function confirmAdd() {
    setBusy(true);
    setStatus(null);
    try {
      const contact = await addContact(token, widget.phone_number, widget.display_name);
      setAdded(true);
      setStatus(`Added ${contact.display_name} (${contact.phone_number})`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, fontSize: 13 }}>
      <div>
        <strong>Add Contact:</strong> {widget.display_name ? `${widget.display_name} — ` : ""}
        <code>{widget.phone_number}</code>
      </div>
      <div>
        <button onClick={() => void confirmAdd()} disabled={busy || added}>
          {added ? "Added" : busy ? "Adding..." : "Add Contact"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: added ? "var(--x-success)" : "var(--x-danger)" }}>{status}</div>}
    </div>
  );
}

function ContactProfileCard({ widget }: { widget: UpsertContactProfileWidget }) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function saveNow() {
    setBusy(true);
    setStatus(null);
    try {
      const res = await upsertContactProfile({
        display_name: widget.display_name,
        phone_number: widget.phone_number,
        xone_username: widget.xone_username,
        email: widget.email,
        telegram: widget.telegram,
        organization: widget.organization,
        role: widget.role,
        preferred_channel: widget.preferred_channel,
        tags: widget.tags,
        fields: widget.fields,
        notes: widget.notes,
        last_topic: widget.last_topic,
        record_interaction: true,
      });
      setSaved(true);
      setStatus(`Saved profile for ${res.display_name}`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <div>
        <strong>Update Contact Profile:</strong> {widget.display_name}
        {widget.organization ? ` (${widget.organization})` : ""}
      </div>
      <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
        {[
          widget.email && `Email: ${widget.email}`,
          widget.telegram && `Telegram: ${widget.telegram}`,
          widget.phone_number && `Phone: ${widget.phone_number}`,
          widget.preferred_channel && `Preferred: ${widget.preferred_channel}`,
          widget.notes && `Notes: ${widget.notes}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <div>
        <button onClick={() => void saveNow()} disabled={busy || saved}>
          {saved ? "Saved" : busy ? "Saving..." : "Save Contact Profile"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: saved ? "var(--x-success)" : "var(--x-danger)" }}>{status}</div>}
    </div>
  );
}

function UpdateUserProfileCard({ widget }: { widget: UpdateUserProfileWidget }) {
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  async function saveNow() {
    setBusy(true);
    setStatus(null);
    try {
      await updateUserProfile({
        display_name: widget.display_name,
        phone_number: widget.phone_number,
        email: widget.email,
        role: widget.role,
        organization: widget.organization,
        city: widget.city,
        language: widget.language,
        preferences: widget.preferences,
        fields: widget.fields,
        notes: widget.notes,
      });
      setSaved(true);
      setStatus("User profile updated.");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <div>
        <strong>Update My Profile:</strong>
      </div>
      <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
        {[
          widget.display_name && `Name: ${widget.display_name}`,
          widget.role && `Role: ${widget.role}`,
          widget.organization && `Org: ${widget.organization}`,
          widget.city && `City: ${widget.city}`,
          widget.language && `Language: ${widget.language}`,
          widget.email && `Email: ${widget.email}`,
          widget.phone_number && `Phone: ${widget.phone_number}`,
          widget.notes && `Notes: ${widget.notes}`,
        ]
          .filter(Boolean)
          .join(" · ") || "Custom attributes / preferences"}
      </div>
      <div>
        <button onClick={() => void saveNow()} disabled={busy || saved}>
          {saved ? "Saved" : busy ? "Saving..." : "Save My Profile"}
        </button>
      </div>
      {status && <div style={{ fontSize: 12, color: saved ? "var(--x-success)" : "var(--x-danger)" }}>{status}</div>}
    </div>
  );
}

function DocumentCard({ widget }: { widget: DocumentWidget }) {
  const [status, setStatus] = useState<string | null>(null);

  async function save() {
    const saved = await window.xone.saveFile(
      `${widget.title}.md`,
      `data:text/markdown;base64,${textToBase64(widget.content)}`,
    );
    setStatus(saved ? `Saved to ${saved}` : null);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>{widget.title}</strong>
        <button onClick={save}>Save as…</button>
      </div>
      {status && <p style={{ fontSize: 12, color: "var(--x-success)", margin: 0 }}>{status}</p>}
      <MarkdownText
        text={widget.content}
        style={{ fontSize: 13, lineHeight: 1.5 }}
      />
    </div>
  );
}

function ArtifactCard({ widget }: { widget: ArtifactWidget }) {
  const versions = widget.versions && widget.versions.length > 0
    ? widget.versions
    : [{ version: 1, title: widget.title, artifactKind: widget.artifactKind, content: widget.content, language: widget.language }];
  const [selectedIdx, setSelectedIdx] = useState(versions.length - 1);
  useEffect(() => {
    setSelectedIdx(versions.length - 1);
  }, [versions.length]);
  const active = versions[Math.min(selectedIdx, versions.length - 1)];

  const [viewMode, setViewMode] = useState<"preview" | "code">(active.artifactKind === "code" ? "code" : "preview");
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  const ext = active.artifactKind === "html" ? "html" : active.artifactKind === "svg" ? "svg" : "txt";
  const mime = active.artifactKind === "html" ? "text/html" : active.artifactKind === "svg" ? "image/svg+xml" : "text/plain";
  const srcDoc =
    active.artifactKind === "svg"
      ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;background:#111;min-height:100vh;">${active.content}</body></html>`
      : active.content;

  async function save() {
    const saved = await window.xone.saveFile(
      `${active.title}.${ext}`,
      `data:${mime};base64,${textToBase64(active.content)}`,
    );
    setStatus(saved ? `Saved to ${saved}` : null);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <strong>
          {active.title} <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>({active.artifactKind})</span>
        </strong>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          {versions.length > 1 && (
            <select
              value={selectedIdx}
              onChange={(e) => setSelectedIdx(Number(e.target.value))}
              style={{ fontSize: 11, background: "var(--x-l2)", color: "var(--x-text)", border: "1px solid var(--x-border-strong)", borderRadius: 4, padding: "2px 4px" }}
            >
              {versions.map((v, i) => (
                <option key={i} value={i}>{`v${v.version}`}</option>
              ))}
            </select>
          )}
          {active.artifactKind !== "code" && (
            <button onClick={() => setViewMode((m) => (m === "preview" ? "code" : "preview"))}>
              {viewMode === "preview" ? "Code" : "Preview"}
            </button>
          )}
          <button onClick={() => setExpanded((e) => !e)}>{expanded ? "Compact" : "Expand"}</button>
          <button onClick={() => void save()}>Save as…</button>
        </div>
      </div>
      {status && <p style={{ fontSize: 12, color: "var(--x-success)", margin: 0 }}>{status}</p>}
      {viewMode === "preview" && active.artifactKind !== "code" ? (
        <iframe
          title={active.title}
          sandbox="allow-scripts"
          srcDoc={srcDoc}
          style={{
            width: "100%",
            height: expanded ? 480 : 280,
            border: "1px solid var(--x-border)",
            borderRadius: 6,
            background: "#fff",
          }}
        />
      ) : (
        <pre
          style={{
            margin: 0,
            padding: 10,
            borderRadius: 6,
            background: "var(--x-l1)",
            color: "var(--x-info)",
            fontSize: 12,
            maxHeight: expanded ? 480 : 260,
            overflow: "auto",
          }}
        >
          <code>{active.content}</code>
        </pre>
      )}
    </div>
  );
}

function ApprovalCard({ widget }: { widget: ApprovalWidget }) {
  const [decision, setDecision] = useState<"pending" | "approved" | "always" | "rejected">("pending");
  async function decide(approved: boolean, always = false) {
    setDecision(approved ? (always ? "always" : "approved") : "rejected");
    await approveToolCall({
      approval_id: widget.approvalId,
      approved,
      always,
      thread_id: widget.threadId,
      tool_name: widget.toolName,
    });
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
      <strong>Permission Required: {widget.toolName}</strong>
      <pre style={{ margin: 0, padding: 8, background: "var(--x-l1)", borderRadius: 6, maxHeight: 140, overflow: "auto" }}>
        {JSON.stringify(widget.arguments, null, 2)}
      </pre>
      {decision === "pending" ? (
        <div style={{ display: "flex", gap: 6 }}>
          <button onClick={() => void decide(true, false)}>Approve Once</button>
          <button onClick={() => void decide(true, true)}>Allow for Session</button>
          <button onClick={() => void decide(false, false)}>Reject</button>
        </div>
      ) : (
        <span style={{ color: decision === "rejected" ? "var(--x-danger)" : "var(--x-success)" }}>
          {decision === "rejected" ? "Rejected" : decision === "always" ? "Allowed for session" : "Approved"}
        </span>
      )}
    </div>
  );
}

const OTHER_OPT = "__other__";

function AskQuestionCard({
  widget,
  onFallbackSend,
}: {
  widget: AskQuestionWidget;
  onFallbackSend?: (text: string) => void;
}) {
  const [selected, setSelected] = useState<Record<number, string[]>>({});
  const [otherText, setOtherText] = useState<Record<number, string>>({});
  const [submitted, setSubmitted] = useState(false);

  function toggle(qIdx: number, opt: string, multi?: boolean) {
    if (submitted) return;
    setSelected((prev) => {
      const cur = prev[qIdx] ?? [];
      if (!multi) return { ...prev, [qIdx]: [opt] };
      return { ...prev, [qIdx]: cur.includes(opt) ? cur.filter((x) => x !== opt) : [...cur, opt] };
    });
  }

  function ensureOtherSelected(qIdx: number, multi?: boolean) {
    if (submitted) return;
    setSelected((prev) => {
      const cur = prev[qIdx] ?? [];
      if (cur.includes(OTHER_OPT)) return prev;
      if (!multi) return { ...prev, [qIdx]: [OTHER_OPT] };
      return { ...prev, [qIdx]: [...cur, OTHER_OPT] };
    });
  }

  async function submit() {
    setSubmitted(true);
    const answers: Record<string, unknown> = {};
    const summaryLines: string[] = [];
    widget.questions.forEach((q, idx) => {
      const picks = (selected[idx] ?? []).filter((x) => x !== OTHER_OPT);
      const custom = (otherText[idx] ?? "").trim();
      if ((selected[idx] ?? []).includes(OTHER_OPT) && custom) {
        picks.push(custom);
      }
      answers[q.question] = picks;
      summaryLines.push(`- ${q.question}: ${picks.length > 0 ? picks.join(", ") : "(tidak dipilih)"}`);
    });
    const ok = await answerAgentQuestion(widget.questionId, answers);
    if (!ok && onFallbackSend) {
      onFallbackSend(`Jawaban saya:\n${summaryLines.join("\n")}`);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, fontSize: 13 }}>
      {widget.questions.map((q, qIdx) => {
        const cur = selected[qIdx] ?? [];
        const inputType = q.multi_select ? "checkbox" : "radio";
        const otherActive = cur.includes(OTHER_OPT);
        return (
          <div key={qIdx} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <strong>{q.question}</strong>
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {q.options.map((opt) => {
                const active = cur.includes(opt);
                return (
                  <label
                    key={opt}
                    style={{
                      display: "flex",
                      alignItems: "flex-start",
                      gap: 8,
                      padding: "6px 10px",
                      borderRadius: 8,
                      border: `1px solid ${active ? "var(--x-info)" : "var(--x-border-strong)"}`,
                      background: active ? "var(--x-l3)" : "var(--x-l2)",
                      color: "var(--x-text)",
                      cursor: submitted ? "default" : "pointer",
                      lineHeight: 1.4,
                    }}
                  >
                    <input
                      type={inputType}
                      name={`q-${widget.questionId}-${qIdx}`}
                      checked={active}
                      disabled={submitted}
                      onChange={() => toggle(qIdx, opt, q.multi_select)}
                      style={{ marginTop: 3, flexShrink: 0 }}
                    />
                    <span>{opt}</span>
                  </label>
                );
              })}
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  padding: "6px 10px",
                  borderRadius: 8,
                  border: `1px solid ${otherActive ? "var(--x-info)" : "var(--x-border-strong)"}`,
                  background: otherActive ? "var(--x-l3)" : "var(--x-l2)",
                  color: "var(--x-text)",
                  cursor: submitted ? "default" : "pointer",
                }}
              >
                <input
                  type={inputType}
                  name={`q-${widget.questionId}-${qIdx}`}
                  checked={otherActive}
                  disabled={submitted}
                  onChange={() => toggle(qIdx, OTHER_OPT, q.multi_select)}
                  style={{ flexShrink: 0 }}
                />
                <span style={{ flexShrink: 0 }}>Other:</span>
                <input
                  type="text"
                  placeholder="Tulis jawaban lain…"
                  value={otherText[qIdx] ?? ""}
                  disabled={submitted}
                  onFocus={() => ensureOtherSelected(qIdx, q.multi_select)}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOtherText((prev) => ({ ...prev, [qIdx]: val }));
                    if (val.trim()) ensureOtherSelected(qIdx, q.multi_select);
                  }}
                  style={{ flex: 1, minWidth: 120, fontSize: 12, padding: "4px 8px" }}
                />
              </label>
            </div>
          </div>
        );
      })}
      {!submitted ? (
        <div>
          <button onClick={() => void submit()}>Submit Answer</button>
        </div>
      ) : (
        <span style={{ color: "var(--x-success)" }}>Answer submitted</span>
      )}
    </div>
  );
}

function SecretRequestCard({ widget }: { widget: SecretRequestWidget }) {
  const [value, setValue] = useState("");
  const [state, setState] = useState<"pending" | "submitted" | "declined">("pending");

  async function submit() {
    const typed = value;
    setState("submitted");
    setValue(""); // never kept around in this component's own state a moment longer than needed
    await submitSecret(widget.requestId, typed);
  }

  async function decline() {
    setState("declined");
    setValue("");
    await submitSecret(widget.requestId, null);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span>🔒</span>
        <strong>{widget.label}</strong>
      </div>
      {widget.reason && <span style={{ color: "var(--x-text-2)" }}>{widget.reason}</span>}
      {state === "pending" ? (
        <>
          <input
            type="password"
            autoComplete="new-password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && value) void submit();
            }}
            placeholder={widget.label}
            style={{
              padding: "6px 8px",
              borderRadius: 6,
              border: "1px solid var(--x-border-strong)",
              background: "var(--x-l1)",
              color: "var(--x-text)",
              fontSize: 13,
            }}
          />
          <div style={{ display: "flex", gap: 6 }}>
            <button onClick={() => void submit()} disabled={!value}>
              Submit
            </button>
            <button onClick={() => void decline()} style={{ background: "transparent" }}>
              Cancel
            </button>
          </div>
          <span style={{ color: "var(--x-text-2)", fontSize: 11 }}>
            This never appears in the chat or gets sent to the model — only used for this one request.
          </span>
        </>
      ) : state === "submitted" ? (
        <span style={{ color: "var(--x-success)" }}>Submitted.</span>
      ) : (
        <span style={{ color: "var(--x-text-2)" }}>Declined.</span>
      )}
    </div>
  );
}

function FileDiffCard({ widget }: { widget: FileDiffWidget }) {
  const [reverted, setReverted] = useState(false);
  const [status, setStatus] = useState("");
  async function handleRevert() {
    const res = await revertCheckpoint(widget.checkpointId);
    setReverted(true);
    setStatus(`Reverted ${res.reverted.length} file(s)`);
  }
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontWeight: 600 }} title={widget.path}>Edited {widget.path.split(/[\\/]/).pop() || widget.path}</span>
        {!reverted ? (
          <button onClick={() => void handleRevert()} style={{ fontSize: 11 }}>Revert</button>
        ) : (
          <span style={{ color: "var(--x-success)" }}>{status}</span>
        )}
      </div>
      <details>
        <summary style={{ cursor: "pointer", color: "var(--x-text-2)" }}>View diff</summary>
        <pre style={{ margin: "4px 0 0", padding: 8, background: "var(--x-l1)", borderRadius: 6, maxHeight: 200, overflow: "auto", fontSize: 11 }}>
          {widget.diff}
        </pre>
      </details>
    </div>
  );
}

function StepsCard({
  widget,
  pinned,
  onTogglePin,
}: {
  widget: StepsWidget;
  pinned?: boolean;
  onTogglePin?: () => void;
}) {
  const icon = (s: string) => (s === "done" ? "✅" : s === "in_progress" ? "⏳" : s === "failed" ? "❌" : "○");
  const total = widget.steps.length;
  const doneCount = widget.steps.filter((s) => s.status === "done").length;
  const pct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 5, fontSize: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong>
          Task Progress — <span style={{ color: "var(--x-success)" }}>{doneCount}/{total} selesai</span>
        </strong>
        {onTogglePin && (
          <button
            type="button"
            onClick={onTogglePin}
            style={{
              fontSize: 11,
              padding: "1px 7px",
              borderRadius: 8,
              border: "1px solid var(--x-border-strong)",
              background: pinned ? "#26374f" : "transparent",
              color: pinned ? "var(--x-info)" : "var(--x-text-2)",
              cursor: "pointer",
            }}
            title={pinned ? "Unpin checklist from above input" : "Pin checklist above input"}
          >
            {pinned ? "📌 Pinned" : "📌 Pin"}
          </button>
        )}
      </div>
      <div style={{ height: 4, borderRadius: 2, background: "var(--x-l3)", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: "#6fc97a", transition: "width 0.2s ease" }} />
      </div>
      {widget.revisionNote && (
        <div style={{ color: "var(--x-info)", fontStyle: "italic", display: "flex", gap: 5, alignItems: "flex-start" }}>
          <span>🔄</span>
          <span>Plan updated: {widget.revisionNote}</span>
        </div>
      )}
      {widget.steps.map((s, idx) => (
        <div key={idx} style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <span>{icon(s.status)}</span>
          <span
            style={{
              color: s.status === "done" ? "var(--x-success)" : s.status === "in_progress" ? "var(--x-info)" : s.status === "failed" ? "var(--x-danger)" : "var(--x-text)",
              fontWeight: s.status === "in_progress" ? 600 : 400,
            }}
          >
            {s.title}
          </span>
        </div>
      ))}
    </div>
  );
}

function basenameOf(p: string): string {
  return p.split(/[\\/]/).pop() || p;
}

function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function buildToolActivityItem(callId: string, name: string, args: Record<string, unknown>): ToolActivityItem {
  const n = name.toLowerCase();
  const startedAt = Date.now();
  if (n === "run_python_inline") {
    return {
      callId,
      name,
      category: "command",
      label: "Python analysis",
      detail: typeof args.code === "string" ? args.code : undefined,
      status: "running",
      startedAt,
    };
  }
  if (n === "bash" || n === "run_command" || n === "run_in_terminal" || n === "execute_command") {
    return {
      callId,
      name,
      category: "command",
      label: "Ran command",
      detail: typeof args.command === "string" ? args.command : undefined,
      status: "running",
      startedAt,
    };
  }
  if (n === "read_file" || n === "view_file" || n === "read_pdf" || n === "read_document") {
    const p = String(args.path ?? args.file_path ?? "");
    return {
      callId,
      name,
      category: "read",
      label: "Read file",
      detail: p ? basenameOf(p) : undefined,
      status: "running",
      startedAt,
    };
  }
  if (n === "write_file" || n === "edit_file" || n === "replace_file" || n === "patch_file") {
    const p = String(args.path ?? args.file_path ?? "");
    return {
      callId,
      name,
      category: "edit",
      label: "Edited file",
      detail: p ? basenameOf(p) : undefined,
      status: "running",
      startedAt,
    };
  }
  if (n.includes("grep") || n === "search_code" || n === "find_in_files") {
    return {
      callId,
      name,
      category: "search_code",
      label: "Searched code",
      detail: String(args.pattern ?? args.query ?? "") || undefined,
      status: "running",
      startedAt,
    };
  }
  if (n.includes("glob") || n === "list_dir" || n === "find_files" || n === "list_files") {
    const target = String(args.pattern ?? args.path ?? args.directory ?? "");
    return {
      callId,
      name,
      category: "search_files",
      label: "Searched for files",
      detail: target ? basenameOf(target) : undefined,
      status: "running",
      startedAt,
    };
  }
  if (n.includes("web") || n.includes("search") || n === "fetch_url") {
    return {
      callId,
      name,
      category: "web",
      label: n.includes("fetch") ? "Fetched page" : "Searched the web",
      detail: String(args.query ?? args.url ?? "") || undefined,
      status: "running",
      startedAt,
    };
  }
  const firstVal = Object.values(args).find((v) => typeof v === "string" && v.trim().length > 0);
  return {
    callId,
    name,
    category: "other",
    label: name.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()),
    detail: typeof firstVal === "string" ? firstVal.slice(0, 80) : undefined,
    status: "running",
    startedAt,
  };
}

function summarizeToolActivity(items: ToolActivityItem[]): string {
  const running = items.find((i) => i.status === "running");
  if (running) {
    if (running.name === "run_python_inline") return "⚙️ Running analysis…";
    if (running.category === "command") return "⚙️ Running command…";
    if (running.category === "read") return running.detail ? `📖 Reading ${running.detail}…` : "📖 Reading file…";
    if (running.category === "edit") return running.detail ? `✏️ Updating ${running.detail}…` : "✏️ Updating file…";
    if (running.category === "search_code" || running.category === "search_files") return "🔍 Searching workspace…";
    if (running.category === "web") return "🌐 Searching the web…";
    return `⚙️ ${running.label}…`;
  }

  const total = items.length;
  const errCount = items.filter((i) => i.status === "error").length;
  if (errCount > 0) {
    return `✕ ${errCount} of ${total} ${total === 1 ? "task" : "tasks"} failed`;
  }
  return `✓ Completed ${total} ${total === 1 ? "task" : "tasks"}`;
}

function ToolActivityCard({ widget }: { widget: ToolActivityWidget }) {
  const [expanded, setExpanded] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const summary = summarizeToolActivity(widget.items);
  const hasRunning = widget.items.some((i) => i.status === "running");
  const startedAt = widget.items[0]?.startedAt ?? now;
  const lastFinishedAt = widget.items.reduce((acc, i) => (i.finishedAt && i.finishedAt > acc ? i.finishedAt : acc), 0);

  useEffect(() => {
    if (!hasRunning) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasRunning]);

  const endMs = hasRunning ? now : lastFinishedAt || startedAt;
  const elapsedS = Math.max(0, Math.floor((endMs - startedAt) / 1000));

  return (
    <div style={{ alignSelf: "flex-start", maxWidth: "85%", fontSize: 13 }}>
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "flex-start",
          textAlign: "left",
          maxWidth: "100%",
          gap: 8,
          background: "transparent",
          border: "none",
          padding: "2px 4px",
          color: "var(--x-text-2)",
          cursor: "pointer",
          fontSize: 13,
          fontWeight: 500,
        }}
      >
        <span>{summary}</span>
        {(hasRunning || elapsedS > 0) && (
          <span style={{ fontSize: 12, color: "var(--x-text)", fontVariantNumeric: "tabular-nums" }}>{elapsedS}s</span>
        )}
        <span style={{ fontSize: 12, opacity: 0.75, transform: expanded ? "rotate(90deg)" : "none", transition: "transform 0.12s" }}>
          ›
        </span>
      </button>
      {expanded && (
        <div
          style={{
            marginTop: 4,
            marginLeft: 4,
            padding: "6px 10px",
            borderLeft: "2px solid var(--x-border-strong)",
            display: "flex",
            flexDirection: "column",
            gap: 6,
            fontSize: 12,
          }}
        >
          {widget.items.map((item) => (
            <div key={item.callId} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <span
                  style={{
                    color:
                      item.status === "done"
                        ? "var(--x-success)"
                        : item.status === "error"
                          ? "var(--x-danger)"
                          : "var(--x-accent)",
                    fontWeight: 700,
                  }}
                >
                  {item.status === "done" ? "✓" : item.status === "error" ? "✕" : "●"}
                </span>
                <span style={{ color: "var(--x-text)", fontWeight: 500 }}>{item.label}</span>
                {item.detail && (
                  <code
                    style={{
                      fontFamily: 'Consolas, "Cascadia Mono", ui-monospace, monospace',
                      fontSize: 11,
                      color: "var(--x-text)",
                      background: "var(--x-code-bg)",
                      padding: "1px 5px",
                      borderRadius: 4,
                      maxWidth: 460,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={item.detail}
                  >
                    {item.detail}
                  </code>
                )}
              </div>
              {item.output && (
                <details style={{ marginLeft: 16 }}>
                  <summary style={{ cursor: "pointer", color: "var(--x-text-2)", fontSize: 11 }}>Output</summary>
                  <pre
                    style={{
                      margin: "3px 0 0",
                      padding: 6,
                      background: "var(--x-l1)",
                      border: "1px solid var(--x-border)",
                      borderRadius: 6,
                      maxHeight: 150,
                      overflow: "auto",
                      fontSize: 11,
                      color: "var(--x-text)",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                    }}
                  >
                    {item.output}
                  </pre>
                </details>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SendMailCard({ widget, token }: { widget: SendMailWidget; token: string }) {
  const [to, setTo] = useState(widget.to);
  const [subject, setSubject] = useState(widget.subject);
  const [body, setBody] = useState(widget.body);
  const [state, setState] = useState<"draft" | "sending" | "sent" | "cancelled">("draft");
  const [error, setError] = useState<string | null>(null);

  async function handleSend() {
    setState("sending");
    setError(null);
    try {
      await sendMail(token, to.trim(), subject.trim(), body);
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("draft");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <strong>Draft Mail</strong>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>To</span>
        <input style={cardInputStyle} value={to} onChange={(e) => setTo(e.target.value)} disabled={state !== "draft"} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Subject</span>
        <input
          style={cardInputStyle}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          disabled={state !== "draft"}
        />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Body</span>
        <textarea
          rows={4}
          style={{ ...cardInputStyle, resize: "vertical" }}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          disabled={state !== "draft"}
        />
      </label>
      {error && <p style={{ color: "var(--x-danger)", margin: 0, fontSize: 12 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
        {state === "draft" && (
          <>
            <button onClick={handleSend} disabled={!to.trim() || !subject.trim()}>
              Send Mail
            </button>
            <button onClick={() => setState("cancelled")}>Cancel</button>
          </>
        )}
        {state === "sending" && <span style={{ color: "var(--x-text-2)" }}>Sending…</span>}
        {state === "sent" && <span style={{ color: "var(--x-success)" }}>Sent to {to}.</span>}
        {state === "cancelled" && <span style={{ color: "var(--x-muted)" }}>Cancelled.</span>}
      </div>
    </div>
  );
}

function SendChatCard({ widget, token }: { widget: SendChatWidget; token: string }) {
  const [to, setTo] = useState(widget.to);
  const [content, setContent] = useState(widget.content);
  const [state, setState] = useState<"draft" | "sending" | "sent" | "cancelled">("draft");
  const [error, setError] = useState<string | null>(null);

  async function handleSend() {
    setState("sending");
    setError(null);
    try {
      await sendChatMessageOnce(token, to.trim(), content);
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("draft");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <strong>Draft Chat Message</strong>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>To</span>
        <input style={cardInputStyle} value={to} onChange={(e) => setTo(e.target.value)} disabled={state !== "draft"} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Message</span>
        <textarea
          rows={3}
          style={{ ...cardInputStyle, resize: "vertical" }}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          disabled={state !== "draft"}
        />
      </label>
      {error && <p style={{ color: "var(--x-danger)", margin: 0, fontSize: 12 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
        {state === "draft" && (
          <>
            <button onClick={handleSend} disabled={!to.trim() || !content.trim()}>
              Send Message
            </button>
            <button onClick={() => setState("cancelled")}>Cancel</button>
          </>
        )}
        {state === "sending" && <span style={{ color: "var(--x-text-2)" }}>Sending…</span>}
        {state === "sent" && <span style={{ color: "var(--x-success)" }}>Sent to {to}.</span>}
        {state === "cancelled" && <span style={{ color: "var(--x-muted)" }}>Cancelled.</span>}
      </div>
    </div>
  );
}

function SendTelegramCard({ widget }: { widget: SendTelegramWidget }) {
  const [to, setTo] = useState(widget.to);
  const [content, setContent] = useState(widget.content);
  const [state, setState] = useState<"draft" | "sending" | "sent" | "cancelled">("draft");
  const [error, setError] = useState<string | null>(null);

  async function handleSend() {
    setState("sending");
    setError(null);
    try {
      await telegramSend({ to: to.trim(), text: content });
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("draft");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <strong>Draft Telegram Message</strong>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>To (chat/group/channel)</span>
        <input style={cardInputStyle} value={to} onChange={(e) => setTo(e.target.value)} disabled={state !== "draft"} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Message</span>
        <textarea
          rows={3}
          style={{ ...cardInputStyle, resize: "vertical" }}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          disabled={state !== "draft"}
        />
      </label>
      {error && <p style={{ color: "var(--x-danger)", margin: 0, fontSize: 12 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
        {state === "draft" && (
          <>
            <button onClick={handleSend} disabled={!to.trim() || !content.trim()}>
              Send Message
            </button>
            <button onClick={() => setState("cancelled")}>Cancel</button>
          </>
        )}
        {state === "sending" && <span style={{ color: "var(--x-text-2)" }}>Sending…</span>}
        {state === "sent" && <span style={{ color: "var(--x-success)" }}>Sent to {to}.</span>}
        {state === "cancelled" && <span style={{ color: "var(--x-muted)" }}>Cancelled.</span>}
      </div>
    </div>
  );
}

function SendWhatsAppCard({ widget }: { widget: SendWhatsAppWidget }) {
  const [to, setTo] = useState(widget.to);
  const [content, setContent] = useState(widget.content);
  const [state, setState] = useState<"draft" | "sending" | "sent" | "cancelled">("draft");
  const [error, setError] = useState<string | null>(null);

  async function handleSend() {
    setState("sending");
    setError(null);
    try {
      await whatsappSend({ to: to.trim(), text: content });
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("draft");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <strong>Draft WhatsApp Message</strong>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>To (contact name or phone number)</span>
        <input style={cardInputStyle} value={to} onChange={(e) => setTo(e.target.value)} disabled={state !== "draft"} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Message</span>
        <textarea
          rows={3}
          style={{ ...cardInputStyle, resize: "vertical" }}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          disabled={state !== "draft"}
        />
      </label>
      {error && <p style={{ color: "var(--x-danger)", margin: 0, fontSize: 12 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
        {state === "draft" && (
          <>
            <button onClick={handleSend} disabled={!to.trim() || !content.trim()}>
              Send Message
            </button>
            <button onClick={() => setState("cancelled")}>Cancel</button>
          </>
        )}
        {state === "sending" && <span style={{ color: "var(--x-text-2)" }}>Sending…</span>}
        {state === "sent" && <span style={{ color: "var(--x-success)" }}>Sent to {to}.</span>}
        {state === "cancelled" && <span style={{ color: "var(--x-muted)" }}>Cancelled.</span>}
      </div>
    </div>
  );
}

function SendEmailCard({ widget }: { widget: SendEmailWidget }) {
  const [to, setTo] = useState(widget.to);
  const [subject, setSubject] = useState(widget.subject);
  const [body, setBody] = useState(widget.body);
  const [state, setState] = useState<"draft" | "sending" | "sent" | "cancelled">("draft");
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<EmailAccountInfo[]>([]);
  const [accountId, setAccountId] = useState<string | null>(null);

  useEffect(() => {
    void listEmailAccounts().then(({ accounts: list }) => {
      setAccounts(list);
      const wantedAddress = widget.account?.toLowerCase();
      const preferred = wantedAddress ? list.find((a) => a.address.toLowerCase() === wantedAddress) : undefined;
      setAccountId(preferred?.id ?? list[0]?.id ?? null);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleSend() {
    if (!accountId) {
      setError("No email account connected.");
      return;
    }
    setState("sending");
    setError(null);
    try {
      await sendEmail(accountId, { to: to.trim(), subject: subject.trim(), body, inReplyTo: widget.inReplyTo });
      setState("sent");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState("draft");
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
      <strong>Draft Email{widget.inReplyTo ? " (reply)" : ""}</strong>
      {accounts.length > 1 && (
        <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>From</span>
          <select
            style={cardInputStyle}
            value={accountId ?? ""}
            onChange={(e) => setAccountId(e.target.value)}
            disabled={state !== "draft"}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.address}
              </option>
            ))}
          </select>
        </label>
      )}
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>To</span>
        <input style={cardInputStyle} value={to} onChange={(e) => setTo(e.target.value)} disabled={state !== "draft"} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Subject</span>
        <input style={cardInputStyle} value={subject} onChange={(e) => setSubject(e.target.value)} disabled={state !== "draft"} />
      </label>
      <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
        <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>Body</span>
        <textarea
          rows={6}
          style={{ ...cardInputStyle, resize: "vertical" }}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          disabled={state !== "draft"}
        />
      </label>
      {error && <p style={{ color: "var(--x-danger)", margin: 0, fontSize: 12 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
        {state === "draft" && (
          <>
            <button onClick={handleSend} disabled={!to.includes("@") || !subject.trim() || !accountId}>
              Send Email
            </button>
            <button onClick={() => setState("cancelled")}>Cancel</button>
          </>
        )}
        {state === "sending" && <span style={{ color: "var(--x-text-2)" }}>Sending…</span>}
        {state === "sent" && <span style={{ color: "var(--x-success)" }}>Sent to {to}.</span>}
        {state === "cancelled" && <span style={{ color: "var(--x-muted)" }}>Cancelled.</span>}
      </div>
    </div>
  );
}

const PROMPT_LINE_HEIGHT = 20;
const PROMPT_MAX_LINES = 5;
const PROMPT_VPAD = 12; // top+bottom padding
const PROMPT_MAX_HEIGHT = PROMPT_LINE_HEIGHT * PROMPT_MAX_LINES + PROMPT_VPAD;

interface Props {
  session: AuthSession;
  thread: ThreadRecord | null;
  activeWorkspacePath: string | null;
  defaultWorkspacePath: string | null;
  onSelectWorkspace: (workspace: Workspace | null) => void;
  onThreadChange: (thread: ThreadRecord) => void;
  onOpenApp: (app: AppTab, peer?: string) => void;
  onOpenFileIn: (app: FileViewerApp, path: string) => void;
}

function loadSavedWorkspaces(userId: number): Workspace[] {
  const raw = localStorage.getItem(savedWorkspacesStorageKey(userId));
  if (!raw) return [];
  try {
    return (JSON.parse(raw) as Workspace[]).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  } catch {
    return [];
  }
}

function recordSavedWorkspace(userId: number, path: string): Workspace {
  const saved = loadSavedWorkspaces(userId);
  const entry: Workspace = { name: folderNameFromPath(path), path, lastOpenedAt: Date.now() };
  const next = [entry, ...saved.filter((w) => w.path !== path)];
  localStorage.setItem(savedWorkspacesStorageKey(userId), JSON.stringify(next));
  return entry;
}

function toDisplay(thread: ThreadRecord | null): DisplayMessage[] {
  if (!thread) return [];
  if (Array.isArray(thread.displayMessages) && thread.displayMessages.length > 0) {
    return thread.displayMessages as DisplayMessage[];
  }
  return thread.history
    .filter((m): m is AgentChatMessage & { role: "user" | "assistant" } => m.role === "user" || m.role === "assistant")
    .map((m) => ({ role: m.role, text: m.content }));
}

function Breadcrumb({
  icon,
  label,
  title,
  maxWidth,
  onClick,
}: {
  icon: string;
  label: string;
  title?: string;
  maxWidth?: number;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 5,
        padding: "3px 9px",
        borderRadius: 14,
        border: "none",
        background: "var(--x-l2)",
        fontSize: 12,
        color: "var(--x-text)",
        cursor: onClick ? "pointer" : "default",
      }}
    >
      <span>{icon}</span>
      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: maxWidth ?? 220 }}>
        {label}
      </span>
      <span style={{ fontSize: 9, color: "var(--x-muted)" }}>{"▾"}</span>
    </button>
  );
}

export default function AgentView({
  session,
  thread,
  activeWorkspacePath,
  defaultWorkspacePath,
  onSelectWorkspace,
  onThreadChange,
  onOpenApp,
  onOpenFileIn,
}: Props) {
  const [messages, setMessages] = useState<DisplayMessage[]>(() => toDisplay(thread));
  const messagesRef = useRef<DisplayMessage[]>(messages);
  const [input, setInput] = useState("");
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const workspaceMenuRef = useRef<HTMLDivElement | null>(null);
  const threadMenuRef = useRef<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<AgentMode>(
    () => (localStorage.getItem(MODE_STORAGE_KEY) as AgentMode | null) ?? "auto",
  );
  const [llmConfig, setLlmConfig] = useState(loadLlmConfig);
  const [modelLabel, setModelLabel] = useState("…");
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [modelChoices, setModelChoices] = useState<{ provider: string; model: string; kind: "local" | "cloud" }[]>([]);
  const modelMenuRef = useRef<HTMLDivElement | null>(null);
  const [planMode, setPlanMode] = useState(false);
  const [stepsPinned, setStepsPinned] = useState(true);
  const [showLiveLog, setShowLiveLog] = useState(false);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = useRef(true);

  const updateScrollButton = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const isNearBottom = distanceFromBottom <= 80;
    stickToBottomRef.current = isNearBottom;
    setShowScrollToBottom(!isNearBottom);
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    stickToBottomRef.current = true;
    setShowScrollToBottom(false);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, []);
  const [slashCommands, setSlashCommands] = useState<SlashCommandInfo[]>([]);
  const [contextUsage, setContextUsage] = useState<{ tokens: number; chars: number }>({ tokens: 0, chars: 0 });
  const [pendingImages, setPendingImages] = useState<ChatImageAttachment[]>([]);
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const attachMenuRef = useRef<HTMLDivElement>(null);
  const [runningBgTasks, setRunningBgTasks] = useState<BackgroundTaskInfo[]>([]);

  useEffect(() => {
    if (!showAttachMenu) return;
    const onDown = (e: MouseEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setShowAttachMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setShowAttachMenu(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [showAttachMenu]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  // Up/Down-arrow recall of past prompts, scoped to the current thread (cleared on thread switch).
  const historyNavRef = useRef<{ index: number; draft: string } | null>(null);

  // Per-thread parallel run states (survive switching threads; support follow-up queueing).
  const runsRef = useRef<Map<string, ThreadRunState>>(new Map());
  const [, setRunTick] = useState(0);
  const bumpRunTick = () => setRunTick((t) => t + 1);
  const activeThreadIdRef = useRef<string | null>(thread?.id ?? null);
  activeThreadIdRef.current = thread?.id ?? null;

  useEffect(() => {
    const onPrefill = (event: Event) => {
      const text = (event as CustomEvent<string>).detail;
      if (!text) return;
      setInput((prev) => (prev ? `${prev}\n\n${text}` : text));
      textareaRef.current?.focus();
    };
    window.addEventListener("xone-assistant-prefill", onPrefill);
    return () => window.removeEventListener("xone-assistant-prefill", onPrefill);
  }, []);
  // Tracks a thread this component itself just created mid-send, so the
  // thread-switch effect below doesn't mistake it for the user navigating
  // away and wipe out the message we just showed (see send()/ensureThread()).
  const pendingThreadIdRef = useRef<string | null>(null);

  const activeRun = thread ? runsRef.current.get(thread.id) : undefined;
  const busy = Boolean(activeRun?.running);
  const activeToolName = activeRun?.activeToolName ?? null;
  const liveProgress = activeRun?.liveProgress ?? "";
  const queuedPrompts = activeRun?.queue ?? [];
  const visibleMessages = activeRun ? activeRun.messages : messages;
  const pinnedStepsWidget = (() => {
    if (!stepsPinned) return undefined;
    const lastUserIdx = visibleMessages.reduce((acc, m, i) => (m.role === "user" && !m.isInjected ? i : acc), -1);
    const currentTurnMessages = lastUserIdx >= 0 ? visibleMessages.slice(lastUserIdx + 1) : visibleMessages;
    return [...currentTurnMessages]
      .reverse()
      .find((m) => m.role === "widget" && m.widget?.kind === "steps")?.widget as StepsWidget | undefined;
  })();

  useEffect(() => {
    stickToBottomRef.current = true;
    const el = messagesScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      setShowScrollToBottom(false);
    }
  }, [thread?.id]);

  useEffect(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
      setShowScrollToBottom(false);
    } else {
      updateScrollButton();
    }
  }, [visibleMessages, busy, updateScrollButton]);

  useEffect(() => {
    listSlashCommands(activeWorkspacePath || defaultWorkspacePath)
      .then(setSlashCommands)
      .catch(() => {});
  }, [activeWorkspacePath, defaultWorkspacePath]);

  // Background tasks (a simulation, a long build, ...) outlive the chat turn that started
  // them, so this polls independently of whether a turn is currently streaming — the "still
  // running" indicator below stays up across turns, thread switches, and idle periods.
  useEffect(() => {
    const threadId = thread?.id;
    if (!threadId) {
      setRunningBgTasks([]);
      return;
    }
    let cancelled = false;
    const poll = () => {
      fetchRunningBackgroundTasks(threadId)
        .then((tasks) => {
          if (!cancelled) setRunningBgTasks(tasks);
        })
        .catch(() => undefined);
    };
    poll();
    const id = setInterval(poll, 8000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [thread?.id]);

  useEffect(() => {
    if (!workspaceMenuOpen && !threadMenuOpen) return;
    const closeAll = () => {
      setWorkspaceMenuOpen(false);
      setThreadMenuOpen(false);
    };
    const onOutside = (e: Event) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (workspaceMenuOpen && !workspaceMenuRef.current?.contains(target)) {
        setWorkspaceMenuOpen(false);
      }
      if (threadMenuOpen && !threadMenuRef.current?.contains(target)) {
        setThreadMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAll();
    };
    window.addEventListener("mousedown", onOutside, true);
    window.addEventListener("focusin", onOutside, true);
    window.addEventListener("blur", closeAll);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onOutside, true);
      window.removeEventListener("focusin", onOutside, true);
      window.removeEventListener("blur", closeAll);
      window.removeEventListener("keydown", onKey);
    };
  }, [workspaceMenuOpen, threadMenuOpen]);

  useEffect(() => {
    if (thread && thread.id === pendingThreadIdRef.current) return;
    const run = thread ? runsRef.current.get(thread.id) : undefined;
    const next = run ? run.messages : toDisplay(thread);
    messagesRef.current = next;
    setMessages(next);
    historyNavRef.current = null;
  }, [thread?.id]);

  // Past prompts for Up/Down recall, oldest first: this thread's sent history plus anything
  // still queued behind a running turn. Scoped per-thread, not shared across conversations.
  function getThreadPromptHistory(): string[] {
    const fromHistory = (thread?.history ?? [])
      .filter((m) => m.role === "user" && m.content.trim())
      .map((m) => m.content);
    return [...fromHistory, ...queuedPrompts];
  }

  useEffect(() => {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  }, [mode]);

  useEffect(() => {
    const syncConfig = () => setLlmConfig(loadLlmConfig());
    window.addEventListener(LLM_CONFIG_EVENT, syncConfig);
    return () => window.removeEventListener(LLM_CONFIG_EVENT, syncConfig);
  }, []);

  useEffect(() => {
    fetchProviders()
      .then((providers) => {
        const info = providers.find((p) => p.name === llmConfig.provider);
        const activeModel = llmConfig.model || info?.default_model || "unknown";
        setModelLabel(`${llmConfig.provider} · ${activeModel}`);
      })
      .catch(() => setModelLabel(`${llmConfig.provider} · ${llmConfig.model ?? "unknown"}`));
  }, [llmConfig.provider, llmConfig.model]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    let cancelled = false;
    async function loadChoices() {
      const choices: { provider: string; model: string; kind: "local" | "cloud" }[] = [];
      try {
        const ollama = await fetchOllamaModels();
        if (ollama.available) {
          for (const m of ollama.models) {
            choices.push({ provider: "ollama", model: m, kind: "local" });
          }
        }
      } catch {
        // ignore
      }
      try {
        const providers = await fetchProviders();
        for (const p of providers) {
          if (p.implemented === false || p.name === "ollama" || p.name === "echo") continue;
          if (!IS_PRO_EDITION && p.name === "xone_pro") continue;
          if (IS_PRO_EDITION && p.requires_api_key) continue;
          if (!p.requires_api_key) {
            choices.push({ provider: p.name, model: p.default_model, kind: p.kind });
            continue;
          }
          try {
            if (await agentApiKeyStatus(p.name)) {
              choices.push({ provider: p.name, model: p.default_model, kind: "cloud" });
            }
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore
      }
      if (!cancelled) setModelChoices(choices);
    }
    void loadChoices();
    const onDown = (e: globalThis.MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => {
      cancelled = true;
      document.removeEventListener("mousedown", onDown);
    };
  }, [modelMenuOpen]);

  async function attachFile() {
    const path = await window.xone.selectFile();
    if (!path) return;
    setInput((prev) => (prev ? `${prev} ` : "") + `@"${path}" `);
    textareaRef.current?.focus();
  }

  function appendImageFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const commaIdx = result.indexOf(",");
        if (commaIdx === -1) return;
        const data_base64 = result.slice(commaIdx + 1);
        setPendingImages((prev) => [
          ...prev.slice(0, 5),
          { data_base64, mime_type: file.type || "image/png", name: file.name || "pasted-image.png" },
        ]);
      };
      reader.readAsDataURL(file);
    }
  }

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const next = Math.min(el.scrollHeight, PROMPT_MAX_HEIGHT);
    el.style.height = `${next}px`;
    el.style.overflowY = el.scrollHeight > PROMPT_MAX_HEIGHT ? "auto" : "hidden";
  }, [input]);

  async function resolveEffectiveWorkspacePath(): Promise<string> {
    if (activeWorkspacePath) return activeWorkspacePath;
    if (defaultWorkspacePath) return defaultWorkspacePath;
    return defaultWorkspacePathFromHome(await window.xone.getHomeDir());
  }

  async function ensureThread(): Promise<ThreadRecord> {
    if (thread) return thread;
    const workspacePath = await resolveEffectiveWorkspacePath();
    const created = createThread(workspacePath);
    pendingThreadIdRef.current = created.id;
    onThreadChange(created);
    return created;
  }

  /** Ask the AI for a short topic title; applied only while the title is still the quick guess. */
  function requestAiTitle(threadId: string, userText: string, assistantText: string): Promise<void> {
    return generateThreadTitle({ provider: llmConfig.provider, model: llmConfig.model, userMessage: userText, assistantMessage: assistantText }).then(
      (aiTitle) => {
        if (!aiTitle || getThread(threadId)?.titleSource !== "auto") return;
        const renamed = renameThread(threadId, aiTitle, "ai");
        if (!renamed) return;
        void syncThreadMemory(renamed);
        const r = runsRef.current.get(threadId);
        if (r) r.thread = { ...r.thread, title: renamed.title, titleSource: "ai" };
        if (activeThreadIdRef.current === threadId) onThreadChange(renamed);
      },
    );
  }

  function updateRunMessages(targetThreadId: string, updater: (prev: DisplayMessage[]) => DisplayMessage[]) {
    const run = runsRef.current.get(targetThreadId);
    if (!run) return;
    run.messages = updater(run.messages);
    if (activeThreadIdRef.current === targetThreadId) {
      messagesRef.current = run.messages;
      setMessages(run.messages);
    }
    bumpRunTick();
  }

  async function runThreadTurn(
    targetThread: ThreadRecord,
    userMessage: string,
    voiceTurn?: { text: string; onTextDelta: (delta: string) => void },
    attachedImages?: ChatImageAttachment[],
  ) {
    const effectiveCwd = await resolveEffectiveWorkspacePath();
    if (targetThread.workspacePath !== effectiveCwd) {
      targetThread.workspacePath = effectiveCwd;
    }

    let run = runsRef.current.get(targetThread.id);
    if (!run) {
      run = {
        running: true,
        isVoice: Boolean(voiceTurn),
        activeToolName: null,
        liveProgress: "",
        abortController: null,
        queue: [],
        messages: toDisplay(targetThread),
        thread: targetThread,
      };
      runsRef.current.set(targetThread.id, run);
    }
    const controller = new AbortController();
    run.running = true;
    run.isVoice = Boolean(voiceTurn);
    run.activeToolName = null;
    run.liveProgress = "";
    run.abortController = controller;
    run.thread = targetThread;

    updateRunMessages(targetThread.id, (prev) => [
      ...prev,
      { role: "user", text: userMessage, images: attachedImages },
    ]);

    let titleRequest: Promise<void> | null = null;
    if (targetThread.history.length === 0 && !getThread(targetThread.id)?.titleSource) {
      const named: ThreadRecord = { ...targetThread, title: titleFromText(userMessage), titleSource: "auto", updatedAt: Date.now() };
      upsertThread(named);
      targetThread = named;
      run.thread = named;
      if (activeThreadIdRef.current === named.id) onThreadChange(named);
      titleRequest = requestAiTitle(named.id, userMessage, "").catch(() => undefined);
    }

    let bubbleText = "";
    let fullAssistantHistory = "";
    let needsNewParagraph = false;
    let wasAborted = false;
    let hadError = false;
    const injectedPrompts: string[] = [];
    const historyBefore = targetThread.history;
    const pendingBashCmds = new Map<string, string>();
    const pendingCastCalls = new Set<string>();

    const isDocStudioTurn =
      IS_PRO_EDITION &&
      (userMessage.toLowerCase().includes("document studio") ||
        historyBefore.some(
          (h) =>
            h.content.toLowerCase().includes("document studio") ||
            h.content.includes("[DOC_CHIPS:"),
        ));
    const hasPlaybookInHistory = historyBefore.some((h) => h.content.includes("XMANDE Document Studio Playbook"));
    const payloadMessage =
      isDocStudioTurn && !hasPlaybookInHistory
        ? `${DOC_STUDIO_PLAYBOOK}\n\n---\nUser request: ${userMessage}`
        : userMessage;

    try {
      await streamAgentChat(
        {
          provider: llmConfig.provider,
          model: llmConfig.model,
          history: historyBefore,
          message: payloadMessage,
          images: attachedImages,
          cwd: effectiveCwd,
          approval_mode: mode,
          plan_mode: planMode,
          thread_id: targetThread.id,
          voice: Boolean(voiceTurn),
          signal: controller.signal,
        },
        (event) => {
          if (event.event_type === "ThinkingDelta") {
            run!.activeToolName = null;
            updateRunMessages(targetThread.id, (prev) => {
              const last = prev[prev.length - 1];
              if (last && last.role === "assistant") {
                const next = [...prev];
                next[next.length - 1] = { ...last, thinking: (last.thinking ?? "") + event.text };
                return next;
              }
              return [...prev, { role: "assistant", text: "", thinking: event.text }];
            });
          } else if (event.event_type === "TextDelta") {
            run!.activeToolName = null;
            run!.liveProgress = "";
            voiceTurn?.onTextDelta(event.text);
            if (
              needsNewParagraph &&
              event.text &&
              bubbleText &&
              !bubbleText.endsWith("\n") &&
              !event.text.startsWith("\n")
            ) {
              bubbleText += "\n\n";
              if (fullAssistantHistory && !fullAssistantHistory.endsWith("\n")) {
                fullAssistantHistory += "\n\n";
              }
            }
            if (event.text) {
              needsNewParagraph = false;
            }
            bubbleText += event.text;
            fullAssistantHistory += event.text;
            const currentBubbleText = bubbleText;
            updateRunMessages(targetThread.id, (prev) => {
              const last = prev[prev.length - 1];
              if (last && last.role === "assistant") {
                const next = [...prev];
                next[next.length - 1] = { ...last, role: "assistant", text: currentBubbleText };
                return next;
              }
              return [...prev, { role: "assistant", text: currentBubbleText }];
            });
          } else if (event.event_type === "ToolCallEvent") {
            const { id: callId, name, arguments: args } = event.tool_call;
            if (name === "update_open_app" && typeof args.content === "string") {
              applyOpenAppContentUpdate({
                content: args.content,
                app: typeof args.app === "string" ? args.app : undefined,
                tab_id: typeof args.tab_id === "string" ? args.tab_id : undefined,
              });
            }
            if (name === "open_page") onOpenApp("browser");
            if (name === "run_in_terminal" && typeof args.command === "string") {
              onOpenApp("terminal");
              const cmd = args.command;
              const toolCwd = typeof args.cwd === "string" ? args.cwd : effectiveCwd;
              setTimeout(() => {
                window.dispatchEvent(new CustomEvent("xone-terminal-run", { detail: { command: cmd, cwd: toolCwd } }));
              }, 80);
            }
            if (name === "bash" && typeof args.command === "string") {
              pendingBashCmds.set(callId, args.command);
            }
            if (name === "cast_to_tv") pendingCastCalls.add(callId);
            const widget = handleUiToolCall(name, args);
            if (!widget && name !== "update_open_app" && name !== "update_focus") {
              const item = buildToolActivityItem(callId, name, args);
              bubbleText = "";
              needsNewParagraph = false;
              if (fullAssistantHistory && !fullAssistantHistory.endsWith("\n")) {
                fullAssistantHistory += "\n\n";
              }
              updateRunMessages(targetThread.id, (prev) => {
                const last = prev[prev.length - 1];
                if (last?.role === "widget" && last.widget?.kind === "tool_activity") {
                  const next = [...prev];
                  next[next.length - 1] = {
                    ...last,
                    widget: { kind: "tool_activity", items: [...last.widget.items, item] },
                  };
                  return next;
                }
                return [...prev, { role: "widget", text: "", widget: { kind: "tool_activity", items: [item] } }];
              });
            }
            if (widget) {
              if (mode === "auto") {
                if (widget.kind === "open_app") {
                  onOpenApp(widget.app, widget.peer);
                } else if (widget.kind === "open_file") {
                  onOpenFileIn(widget.app, widget.path);
                }
              }
              run!.activeToolName = null;
              run!.liveProgress = "";
              bubbleText = "";
              needsNewParagraph = false;
              if (fullAssistantHistory && !fullAssistantHistory.endsWith("\n")) {
                fullAssistantHistory += "\n\n";
              }
              updateRunMessages(targetThread.id, (prev) => {
                if (widget.kind === "steps") {
                  const lastUserIdx = prev.reduce((acc, m, i) => (m.role === "user" && !m.isInjected ? i : acc), -1);
                  let idx = -1;
                  for (let i = prev.length - 1; i > lastUserIdx; i--) {
                    if (prev[i].role === "widget" && prev[i].widget?.kind === "steps") {
                      idx = i;
                      break;
                    }
                  }
                  if (idx !== -1) {
                    const next = [...prev];
                    next[idx] = { role: "widget", text: "", widget };
                    return next;
                  }
                }
                if (widget.kind === "artifact") {
                  const idx = prev.findIndex(
                    (m) =>
                      m.role === "widget" &&
                      m.widget?.kind === "artifact" &&
                      ((widget.artifactId && m.widget.artifactId === widget.artifactId) ||
                        (!widget.artifactId && m.widget.title === widget.title)),
                  );
                  if (idx !== -1) {
                    const existing = prev[idx].widget as ArtifactWidget;
                    const existingVers = existing.versions ?? [
                      {
                        version: 1,
                        title: existing.title,
                        artifactKind: existing.artifactKind,
                        content: existing.content,
                        language: existing.language,
                      },
                    ];
                    const nextVer: ArtifactVersion = {
                      version: existingVers.length + 1,
                      title: widget.title,
                      artifactKind: widget.artifactKind,
                      content: widget.content,
                      language: widget.language,
                    };
                    const next = [...prev];
                    next[idx] = {
                      role: "widget",
                      text: "",
                      widget: { ...widget, versions: [...existingVers, nextVer] },
                    };
                    return next;
                  }
                }
                return [...prev, { role: "widget", text: "", widget }];
              });
            } else {
              if (bubbleText) {
                needsNewParagraph = true;
              }
              run!.activeToolName = name;
              run!.liveProgress = "";
              bumpRunTick();
            }
          } else if (event.event_type === "ToolProgressEvent") {
            run!.liveProgress = (run!.liveProgress + event.chunk).slice(-1200);
            bumpRunTick();
          } else if (event.event_type === "ApprovalRequestEvent") {
            run!.activeToolName = null;
            bumpRunTick();
            updateRunMessages(targetThread.id, (prev) => [
              ...prev,
              {
                role: "widget",
                text: "",
                widget: {
                  kind: "approval",
                  approvalId: event.approval_id,
                  threadId: targetThread.id,
                  toolName: event.tool_name,
                  arguments: event.arguments,
                },
              },
            ]);
          } else if (event.event_type === "AskQuestionEvent") {
            run!.activeToolName = null;
            bumpRunTick();
            updateRunMessages(targetThread.id, (prev) => [
              ...prev,
              {
                role: "widget",
                text: "",
                widget: {
                  kind: "ask_question",
                  questionId: event.question_id,
                  questions: event.questions,
                },
              },
            ]);
          } else if (event.event_type === "SecretRequestEvent") {
            run!.activeToolName = null;
            bumpRunTick();
            updateRunMessages(targetThread.id, (prev) => [
              ...prev,
              {
                role: "widget",
                text: "",
                widget: {
                  kind: "secret_request",
                  requestId: event.request_id,
                  label: event.label,
                  reason: event.reason,
                },
              },
            ]);
          } else if (event.event_type === "FileDiffEvent") {
            // No inline card for this anymore — the compact "Ran command, edited X" activity
            // summary already says a file changed. Reverting is now on-demand only: the model
            // calls revert_last_edit itself when the user actually asks to undo a change,
            // using the server-side checkpoint directly, so nothing needs to be tracked here.
          } else if (event.event_type === "InjectedPromptEvent") {
            // A follow-up sent while this turn was busy just joined the live conversation
            // (see injectPrompt() in send()) — show it as its own message, and drop it from
            // the local queue so the finally-block fallback below doesn't also replay it as
            // a brand new turn once this one ends.
            injectedPrompts.push(event.content);
            updateRunMessages(targetThread.id, (prev) => [
              ...prev,
              { role: "user", text: event.content, isInjected: true },
            ]);
            const queueIdx = run!.queue.indexOf(event.content);
            if (queueIdx !== -1) run!.queue.splice(queueIdx, 1);
            bumpRunTick();
          } else if (event.event_type === "UsageEvent") {
            setContextUsage((prev) => ({
              tokens: event.input_tokens + event.output_tokens || prev.tokens,
              chars: event.context_chars || prev.chars,
            }));
          } else if (event.event_type === "ToolResultEvent") {
            run!.activeToolName = null;
            run!.liveProgress = "";
            bumpRunTick();
            const rawResult = typeof event.result === "string" ? event.result : String(event.result ?? "");
            const isErr = Boolean((event as { is_error?: boolean }).is_error);
            updateRunMessages(targetThread.id, (prev) =>
              prev.map((m) => {
                if (m.role !== "widget" || m.widget?.kind !== "tool_activity") return m;
                const idx = m.widget.items.findIndex((i) => i.callId === event.tool_call_id);
                if (idx === -1) return m;
                const items = [...m.widget.items];
                items[idx] = {
                  ...items[idx],
                  status: isErr ? "error" : "done",
                  finishedAt: Date.now(),
                  output: rawResult.length > 2000 ? `${rawResult.slice(0, 2000)}…` : rawResult,
                };
                return { ...m, widget: { kind: "tool_activity", items } };
              }),
            );
            if (pendingCastCalls.delete(event.tool_call_id)) {
              // A document: open it in XMANDE's viewer, whose Out-View then goes to the TV.
              try {
                const res = JSON.parse(event.result) as { ui_action?: string; app?: string; path?: string; tv?: string | null };
                if (res.ui_action === "cast_outview" && res.path && VALID_FILE_VIEWERS.has(res.app as FileViewerApp)) {
                  requestShare(res.path, "cast", res.tv ?? undefined);
                  onOpenFileIn(res.app as FileViewerApp, res.path);
                }
              } catch {
                // a plain text result: a video, or an error — nothing to open
              }
            }
            const cmd = pendingBashCmds.get(event.tool_call_id);
            if (cmd) {
              pendingBashCmds.delete(event.tool_call_id);
              window.dispatchEvent(
                new CustomEvent("xone-terminal-log", {
                  detail: { command: cmd, output: event.result, cwd: effectiveCwd },
                }),
              );
            }
          } else if (event.event_type === "Done") {
            if (event.error) {
              hadError = true;
              run!.activeToolName = null;
              updateRunMessages(targetThread.id, (prev) => [...prev, { role: "tool", text: `error: ${event.error}` }]);
            } else if (event.unverified) {
              const warning = event.verification_warning || "Hasil belum terverifikasi sepenuhnya.";
              updateRunMessages(targetThread.id, (prev) => {
                const next = [...prev];
                for (let i = next.length - 1; i >= 0; i--) {
                  if (next[i].role === "assistant") {
                    next[i] = { ...next[i], verificationWarning: warning };
                    return next;
                  }
                }
                return [...next, { role: "assistant", text: "", verificationWarning: warning }];
              });
            }
          }
        },
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        wasAborted = true;
        updateRunMessages(targetThread.id, (prev) => [...prev, { role: "tool", text: "Stopped." }]);
      } else {
        hadError = true;
        // A bare "network error"/"Failed to fetch" here means the long-lived streaming connection to the
        // agent-core backend itself dropped mid-run (e.g. it crashed or restarted) — not a tool failure, so
        // say that plainly instead of surfacing the opaque browser-level message.
        const rawMessage = err instanceof Error ? err.message : String(err);
        const text = /network error|failed to fetch/i.test(rawMessage)
          ? "error: lost connection to the agent server mid-run (it may have crashed or restarted). Anything already reported as done above was not re-checked after this point."
          : `error: ${rawMessage}`;
        updateRunMessages(targetThread.id, (prev) => [...prev, { role: "tool", text }]);
      }
    } finally {
      if (wasAborted || hadError || run.queue.length === 0) {
        updateRunMessages(targetThread.id, (prev) => {
          const lastUserIdx = prev.reduce((acc, m, i) => (m.role === "user" && !m.isInjected ? i : acc), -1);
          return prev.map((m, idx) => {
            if (idx <= lastUserIdx || m.role !== "widget" || !m.widget) return m;
            if (m.widget.kind === "tool_activity" && m.widget.items.some((i) => i.status === "running")) {
              return {
                ...m,
                widget: {
                  kind: "tool_activity" as const,
                  items: m.widget.items.map((i) =>
                    i.status === "running"
                      ? { ...i, status: (wasAborted || hadError ? "error" : "done") as "error" | "done", finishedAt: Date.now() }
                      : i,
                  ),
                },
              };
            }
            if (m.widget.kind === "steps") {
              const steps = m.widget.steps;
              const hasOpenStep = steps.some((s) => s.status === "in_progress" || s.status === "pending");
              // The model self-reports this checklist via update_steps — it can claim "done" on every
              // step and then still hit an error afterward (a late verification or cleanup command).
              // Don't let a stale "all done" self-report stand uncontested against a real run failure.
              const falselyAllDone = hadError && !hasOpenStep && steps.length > 0 && steps.every((s) => s.status === "done");
              if (hasOpenStep || falselyAllDone) {
                return {
                  ...m,
                  widget: {
                    kind: "steps" as const,
                    revisionNote: m.widget.revisionNote,
                    steps: steps.map((s, i) => {
                      if (wasAborted || hadError) {
                        if (s.status === "in_progress") return { ...s, status: "failed" };
                        if (falselyAllDone && i === steps.length - 1) return { ...s, status: "failed" };
                        return s;
                      }
                      return s.status === "in_progress" || s.status === "pending" ? { ...s, status: "done" } : s;
                    }),
                  },
                };
              }
            }
            return m;
          });
        });
      }
      const newHistory: AgentChatMessage[] = [
        ...historyBefore,
        { role: "user", content: userMessage },
        ...injectedPrompts.map((text) => ({ role: "user" as const, content: text })),
        { role: "assistant", content: fullAssistantHistory },
      ];
      // The title may have changed while this turn ran (AI title, a rename): keep the stored one.
      const stored = getThread(targetThread.id);
      const updated: ThreadRecord = {
        ...targetThread,
        history: newHistory,
        displayMessages: run.messages,
        updatedAt: Date.now(),
        title: stored?.title ?? targetThread.title,
        titleSource: stored?.titleSource ?? targetThread.titleSource,
      };
      upsertThread(updated);
      void syncThreadMemory(updated);
      run.thread = updated;
      if (pendingThreadIdRef.current === updated.id) {
        pendingThreadIdRef.current = null;
      }
      if (activeThreadIdRef.current === updated.id) {
        onThreadChange(updated);
      }

      // Still only the quick guess (the first prompt was a greeting, or the early request
      // failed)? Try again with the answer as context, up to the third turn.
      const userTurns = newHistory.filter((m) => m.role === "user");
      if (userTurns.length <= 3 && fullAssistantHistory.trim()) {
        void (titleRequest ?? Promise.resolve()).then(() => {
          if (getThread(updated.id)?.titleSource !== "auto") return;
          const recent = userTurns.slice(-3).map((m) => m.content).join(" / ");
          void requestAiTitle(updated.id, recent, fullAssistantHistory).catch(() => undefined);
        });
      }

      if (!wasAborted && run.queue.length > 0) {
        const nextPrompt = run.queue.shift()!;
        bumpRunTick();
        void runThreadTurn(updated, nextPrompt);
      } else {
        run.running = false;
        run.activeToolName = null;
        run.abortController = null;
        bumpRunTick();
      }
    }
  }

  /** Sends the prompt box (or queues it if the current thread is already running). */
  async function send(voiceTurn?: { text: string; onTextDelta: (delta: string) => void }, overrideText?: string) {
    historyNavRef.current = null;
    stickToBottomRef.current = true;
    const rawText = (voiceTurn ? voiceTurn.text : (overrideText ?? input)).trim();
    if (!voiceTurn && rawText.toLowerCase() === "/clear") {
      setInput("");
      setPendingImages([]);
      const workspacePath = await resolveEffectiveWorkspacePath();
      const fresh = createThread(workspacePath);
      onThreadChange(fresh);
      return;
    }
    const imagesToSend = voiceTurn ? [] : pendingImages;
    const userMessage = rawText || (imagesToSend.length > 0 ? "Please inspect the attached image(s)." : "");
    if (!userMessage) return;

    // Voice mode & voice dictation remain strictly single-turn and non-parallel.
    if (voiceTurn) {
      if (Array.from(runsRef.current.values()).some((r) => r.running)) return;
      const currentThread = await ensureThread();
      await runThreadTurn(currentThread, userMessage, voiceTurn);
      return;
    }

    setInput("");
    setPendingImages([]);
    const currentThread = await ensureThread();
    const existingRun = runsRef.current.get(currentThread.id);
    if (existingRun?.running) {
      if (existingRun.isVoice) return;
      existingRun.queue.push(userMessage);
      bumpRunTick();
      // Best-effort: also hand it straight to the backend so the in-progress turn can pick it
      // up between tool rounds (an InjectedPromptEvent then removes it from the queue above).
      // If this fails or the running turn never checks in time, the queue entry is the
      // fallback — it still runs as its own turn once the current one finishes, same as before.
      void injectPrompt(currentThread.id, userMessage).catch(() => undefined);
      return;
    }

    await runThreadTurn(currentThread, userMessage, undefined, imagesToSend.length > 0 ? imagesToSend : undefined);
  }

  const [docStudioNotes, setDocStudioNotes] = useState("");

  function sendQuickText(text: string) {
    if (!thread) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const existingRun = runsRef.current.get(thread.id);
    if (existingRun?.running) return;
    void runThreadTurn(thread, trimmed);
  }

  function stop() {
    if (!thread) return;
    const run = runsRef.current.get(thread.id);
    if (!run) return;
    run.queue = [];
    run.abortController?.abort();
    bumpRunTick();
  }

  function removeQueuedPrompt(idx: number) {
    if (!thread) return;
    const run = runsRef.current.get(thread.id);
    if (!run) return;
    run.queue = run.queue.filter((_, i) => i !== idx);
    bumpRunTick();
  }
  const sendRef = useRef(send);
  sendRef.current = send;

  function renderWidget(widget: Widget, key: number) {
    if (widget.kind === "document") {
      return (
        <div key={key} style={cardContainerStyle}>
          <DocumentCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "artifact") {
      return (
        <div key={key} style={{ ...cardContainerStyle, maxWidth: 640 }}>
          <ArtifactCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "approval") {
      return (
        <div key={key} style={cardContainerStyle}>
          <ApprovalCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "ask_question") {
      return (
        <div key={key} style={cardContainerStyle}>
          <AskQuestionCard widget={widget} onFallbackSend={(txt) => void sendRef.current({ text: txt, onTextDelta: () => {} })} />
        </div>
      );
    }
    if (widget.kind === "secret_request") {
      return (
        <div key={key} style={cardContainerStyle}>
          <SecretRequestCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "file_diff") {
      return (
        <div key={key} style={cardContainerStyle}>
          <FileDiffCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "tool_activity") {
      return <ToolActivityCard key={key} widget={widget} />;
    }
    if (widget.kind === "steps") {
      if (stepsPinned && widget === pinnedStepsWidget) return null;
      return (
        <div key={key} style={cardContainerStyle}>
          <StepsCard widget={widget} pinned={stepsPinned} onTogglePin={() => setStepsPinned((p) => !p)} />
        </div>
      );
    }
    if (widget.kind === "print_document") {
      return (
        <div key={key} style={cardContainerStyle}>
          <PrintCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "workstation_run") {
      return (
        <div key={key} style={cardContainerStyle}>
          <WorkstationRunCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "workstation_transfer") {
      return (
        <div key={key} style={cardContainerStyle}>
          <WorkstationTransferCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "workstation_submit_job") {
      return (
        <div key={key} style={cardContainerStyle}>
          <WorkstationSubmitJobCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "serial_send") {
      return (
        <div key={key} style={cardContainerStyle}>
          <SerialSendCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "smarthome_control") {
      return (
        <div key={key} style={cardContainerStyle}>
          <SmartHomeControlCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "mqtt_publish") {
      return (
        <div key={key} style={cardContainerStyle}>
          <MqttPublishCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "add_contact") {
      return (
        <div key={key} style={cardContainerStyle}>
          <AddContactCard widget={widget} token={session.token} />
        </div>
      );
    }
    if (widget.kind === "upsert_contact_profile") {
      return (
        <div key={key} style={cardContainerStyle}>
          <ContactProfileCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "update_user_profile") {
      return (
        <div key={key} style={cardContainerStyle}>
          <UpdateUserProfileCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "open_app") {
      return (
        <div
          key={key}
          style={{
            ...cardContainerStyle,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            fontSize: 13,
          }}
        >
          <span>
            Open <strong>{widget.app}</strong>
            {widget.peer ? ` with ${widget.peer}` : ""}
          </span>
          <button onClick={() => onOpenApp(widget.app, widget.peer)}>Open</button>
        </div>
      );
    }
    if (widget.kind === "open_file") {
      return (
        <div
          key={key}
          style={{
            ...cardContainerStyle,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            fontSize: 13,
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", color: "var(--x-text)" }}>
            Open{" "}
            <code
              style={{
                color: "var(--x-text)",
                fontWeight: 600,
                fontFamily: 'Consolas, "Cascadia Mono", ui-monospace, monospace',
                background: "var(--x-code-bg)",
                padding: "1px 5px",
                borderRadius: 4,
              }}
            >
              {widget.path}
            </code>{" "}
            in <strong>{widget.app}</strong>
          </span>
          <button
            onClick={() => {
              const ext = widget.path.split(".").pop()?.toLowerCase() ?? "";
              if (["ppt", "doc", "xls"].includes(ext)) {
                void window.xone.openPath(widget.path);
              } else {
                onOpenFileIn(widget.app, widget.path);
              }
            }}
          >
            Open
          </button>
        </div>
      );
    }
    if (widget.kind === "calendar_event") {
      return (
        <div
          key={key}
          style={{
            ...cardContainerStyle,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            fontSize: 13,
          }}
        >
          <div>
            <div>
              <strong>Calendar event added:</strong> {widget.title}
            </div>
            <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
              {widget.date}
              {widget.time ? ` ${widget.time}` : ""}
              {widget.description ? ` — ${widget.description}` : ""}
            </div>
          </div>
          <button onClick={() => onOpenApp("calendar")}>Open Calendar</button>
        </div>
      );
    }
    if (widget.kind === "alarm") {
      return (
        <div
          key={key}
          style={{
            ...cardContainerStyle,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            fontSize: 13,
          }}
        >
          <span>
            <strong>Alarm set:</strong> {widget.time}
            {widget.label ? ` (${widget.label})` : ""}
          </span>
        </div>
      );
    }
    if (widget.kind === "timer") {
      return (
        <div
          key={key}
          style={{
            ...cardContainerStyle,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
            fontSize: 13,
          }}
        >
          <span>
            <strong>Timer started:</strong> {widget.minutes} min
            {widget.label ? ` (${widget.label})` : ""}
          </span>
        </div>
      );
    }
    if (widget.kind === "send_mail") {
      if (!IS_PRO_EDITION) return null;
      return (
        <div key={key} style={cardContainerStyle}>
          <SendMailCard widget={widget} token={session.token} />
        </div>
      );
    }
    if (widget.kind === "send_chat") {
      if (!IS_PRO_EDITION) return null;
      return (
        <div key={key} style={cardContainerStyle}>
          <SendChatCard widget={widget} token={session.token} />
        </div>
      );
    }
    if (widget.kind === "send_telegram") {
      return (
        <div key={key} style={cardContainerStyle}>
          <SendTelegramCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "send_whatsapp") {
      return (
        <div key={key} style={cardContainerStyle}>
          <SendWhatsAppCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "send_email") {
      return (
        <div key={key} style={cardContainerStyle}>
          <SendEmailCard widget={widget} />
        </div>
      );
    }
    if (widget.kind === "fill_form") {
      return (
        <div key={key} style={{ ...cardContainerStyle, display: "flex", flexDirection: "column", gap: 6, fontSize: 13 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
            <strong>Form filled (not submitted)</strong>
            <button onClick={() => onOpenApp("browser")}>Open Browser</button>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, color: "var(--x-text)" }}>
            {widget.answers.map((a, idx) => (
              <li key={idx}>
                <strong>{a.field}:</strong> {a.value}
              </li>
            ))}
          </ul>
          <span style={{ fontSize: 11, color: "var(--x-text-2)" }}>
            Review the answers in XMANDE Browser and click Submit yourself.
          </span>
        </div>
      );
    }
    return null;
  }

  const isNoWorkspace = isDefaultWorkspacePath(activeWorkspacePath, defaultWorkspacePath);
  const effectiveWorkspacePath = isNoWorkspace ? defaultWorkspacePath : activeWorkspacePath;
  const workspaceThreads = effectiveWorkspacePath ? listThreads(effectiveWorkspacePath) : [];
  const hasMultipleThreads = workspaceThreads.length > 1;
  const workspaceLabel = isNoWorkspace
    ? NO_WORKSPACE_LABEL
    : folderNameFromPath(activeWorkspacePath as string);
  const workspaceTooltip = isNoWorkspace
    ? (defaultWorkspacePath ?? NO_WORKSPACE_LABEL)
    : (activeWorkspacePath ?? NO_WORKSPACE_LABEL);

  async function browseWorkspace() {
    setWorkspaceMenuOpen(false);
    const chosen = await window.xone.selectDirectory();
    if (!chosen) return;
    if (isDefaultWorkspacePath(chosen, defaultWorkspacePath)) {
      onSelectWorkspace(null);
      return;
    }
    const ws = recordSavedWorkspace(session.userId, chosen);
    onSelectWorkspace(ws);
  }

  return (
    <div
      style={{ display: "flex", flexDirection: "column", height: "100%", maxWidth: 800 }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const files = e.dataTransfer?.files;
        if (!files || files.length === 0) return;
        const imgs: File[] = [];
        const paths: string[] = [];
        for (const f of Array.from(files)) {
          if (f.type.startsWith("image/")) {
            imgs.push(f);
          } else {
            const p = (f as File & { path?: string }).path;
            if (p) paths.push(`@"${p}"`);
          }
        }
        if (imgs.length > 0) appendImageFiles(imgs);
        if (paths.length > 0) setInput((prev) => (prev ? `${prev} ` : "") + paths.join(" ") + " ");
      }}
    >
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, flexShrink: 0, marginBottom: 6 }}>
        <Breadcrumb icon={"🖥️"} label="This Computer" />
        <div ref={workspaceMenuRef} style={{ position: "relative" }}>
          <Breadcrumb
            icon={"📁"}
            label={workspaceLabel}
            title={workspaceTooltip}
            maxWidth={260}
            onClick={() => {
              setThreadMenuOpen(false);
              setWorkspaceMenuOpen((v) => !v);
            }}
          />
          {workspaceMenuOpen && (
            <div
              style={{
                position: "absolute",
                left: 0,
                top: "calc(100% + 4px)",
                zIndex: 50,
                minWidth: 220,
                maxWidth: 320,
                background: "var(--x-l2)",
                border: "1px solid var(--x-border-strong)",
                borderRadius: 8,
                padding: 4,
                boxShadow: "0 6px 18px rgba(0,0,0,0.45)",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setWorkspaceMenuOpen(false);
                  onSelectWorkspace(null);
                }}
                title={defaultWorkspacePath ?? NO_WORKSPACE_LABEL}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  width: "100%",
                  textAlign: "left",
                  background: isNoWorkspace ? "var(--x-selected-bg)" : "transparent",
                  border: "none",
                  color: "var(--x-text)",
                  padding: "6px 8px",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                <span>{NO_WORKSPACE_LABEL}</span>
                <span style={{ fontSize: 10, color: "var(--x-muted)" }}>XMANDE</span>
              </button>
              {loadSavedWorkspaces(session.userId)
                .filter((w) => !isDefaultWorkspacePath(w.path, defaultWorkspacePath))
                .map((w) => {
                  const selected = !isNoWorkspace && activeWorkspacePath === w.path;
                  return (
                    <button
                      type="button"
                      key={w.path}
                      onClick={() => {
                        setWorkspaceMenuOpen(false);
                        const ws = recordSavedWorkspace(session.userId, w.path);
                        onSelectWorkspace(ws);
                      }}
                      title={w.path}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        width: "100%",
                        textAlign: "left",
                        background: selected ? "var(--x-selected-bg)" : "transparent",
                        border: "none",
                        color: "var(--x-text)",
                        padding: "5px 8px",
                        borderRadius: 6,
                        cursor: "pointer",
                        fontSize: 12,
                      }}
                    >
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }}>
                        {folderNameFromPath(w.path)}
                      </span>
                      <span
                        style={{
                          fontSize: 10,
                          color: "var(--x-muted)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          maxWidth: "100%",
                        }}
                      >
                        {w.path}
                      </span>
                    </button>
                  );
                })}
              <div style={{ height: 1, background: "var(--x-l4)", margin: "2px 0" }} />
              <button
                type="button"
                onClick={() => void browseWorkspace()}
                style={{
                  width: "100%",
                  textAlign: "left",
                  background: "transparent",
                  border: "none",
                  color: "var(--x-info)",
                  padding: "6px 8px",
                  borderRadius: 6,
                  cursor: "pointer",
                  fontSize: 12,
                }}
              >
                + Browse folder…
              </button>
            </div>
          )}
        </div>
        <div ref={threadMenuRef} style={{ position: "relative" }}>
          <Breadcrumb
            icon={"💬"}
            label={thread?.title ?? "New thread"}
            title={
              hasMultipleThreads
                ? `Click to switch threads (${workspaceThreads.length} threads in ${workspaceLabel})`
                : (thread?.title ?? "New thread")
            }
            onClick={
              hasMultipleThreads
                ? () => {
                    setWorkspaceMenuOpen(false);
                    setThreadMenuOpen((v) => !v);
                  }
                : undefined
            }
          />
          {threadMenuOpen && hasMultipleThreads && (
            <div
              style={{
                position: "absolute",
                left: 0,
                top: "calc(100% + 4px)",
                zIndex: 50,
                minWidth: 230,
                maxWidth: 320,
                maxHeight: 280,
                overflowY: "auto",
                background: "var(--x-l2)",
                border: "1px solid var(--x-border-strong)",
                borderRadius: 8,
                padding: 4,
                boxShadow: "0 6px 18px rgba(0,0,0,0.45)",
                display: "flex",
                flexDirection: "column",
                gap: 2,
              }}
            >
              {workspaceThreads.map((t) => {
                const selected = t.id === thread?.id;
                const msgCount = t.history.filter((m) => m.role === "user" || m.role === "assistant").length;
                return (
                  <button
                    type="button"
                    key={t.id}
                    onClick={() => {
                      setThreadMenuOpen(false);
                      onThreadChange(t);
                    }}
                    title={t.title}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "stretch",
                      gap: 2,
                      width: "100%",
                      textAlign: "left",
                      background: selected ? "var(--x-selected-bg)" : "transparent",
                      border: "none",
                      color: "var(--x-text)",
                      padding: "6px 8px",
                      borderRadius: 6,
                      cursor: "pointer",
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span
                        style={{
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                          fontWeight: selected ? 600 : 400,
                        }}
                      >
                        {t.title}
                      </span>
                      <span style={{ fontSize: 10, color: "var(--x-muted)", flexShrink: 0 }}>
                        {formatRelativeTime(t.updatedAt)}
                      </span>
                    </div>
                    <span style={{ fontSize: 10, color: "var(--x-muted)" }}>{msgCount} msg</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
      <div style={{ flex: 1, minHeight: 0, position: "relative", display: "flex", flexDirection: "column" }}>
        <div
          ref={messagesScrollRef}
          onScroll={updateScrollButton}
          style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: 8 }}
        >
        {visibleMessages.length === 0 && (
          <div
            style={{
              margin: "auto",
              maxWidth: 540,
              width: "100%",
              padding: 18,
              borderRadius: 14,
              background: "var(--x-l1)",
              border: "1px solid var(--x-border)",
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  background: "var(--x-accent-soft)",
                  color: "var(--x-info)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3l1.9 5.8L20 10.7l-6.1 1.9L12 18.4l-1.9-5.8L4 10.7l6.1-1.9z" />
                </svg>
              </div>
              <div>
                <div style={{ fontSize: 15, fontWeight: 600 }}>How can I help you?</div>
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
                  Ask anything, attach files/images, or pick a quick prompt.
                </div>
              </div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {[
                "Summarize today's priorities and action items",
                "Brainstorm ideas or draft a quick message",
                "Explain a concept or analyze an attached file",
              ].map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => {
                    setInput(prompt);
                  }}
                  style={{
                    textAlign: "left",
                    padding: "9px 12px",
                    borderRadius: 10,
                    border: "1px solid var(--x-border)",
                    background: "var(--x-l0)",
                    color: "var(--x-text)",
                    fontSize: 12.5,
                    cursor: "pointer",
                  }}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
        {visibleMessages.map((m, i) =>
          m.role === "widget" && m.widget ? (
            renderWidget(m.widget, i)
          ) : (
            <div
              key={i}
              style={{
                alignSelf: m.role === "user" ? "flex-end" : "flex-start",
                background: m.role === "user" ? "var(--x-bubble-user)" : "var(--x-bubble-ai)",
                color: m.role === "user" ? "var(--x-bubble-user-text)" : "var(--x-text)",
                border: m.role === "user" ? "none" : "1px solid var(--x-bubble-ai-border)",
                boxShadow: m.role === "user" ? "none" : "var(--x-bubble-shadow)",
                borderRadius: 12,
                padding: "6px 10px",
                maxWidth: "80%",
                whiteSpace: m.role === "assistant" ? "normal" : "pre-wrap",
                fontFamily: m.role === "tool" ? "monospace" : "inherit",
                fontSize: m.role === "tool" ? 12 : 14,
              }}
            >
              {m.images && m.images.length > 0 && (
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: m.text ? 6 : 0 }}>
                  {m.images.map((img, idx) => (
                    <img
                      key={idx}
                      src={`data:${img.mime_type};base64,${img.data_base64}`}
                      alt={img.name || "attachment"}
                      style={{ maxWidth: 180, maxHeight: 140, borderRadius: 6, objectFit: "cover" }}
                    />
                  ))}
                </div>
              )}
              {m.thinking && (
                <details style={{ marginBottom: 6, fontSize: 12, color: "var(--x-text)" }}>
                  <summary style={{ cursor: "pointer" }}>Thinking</summary>
                  <pre style={{ margin: "4px 0 0", whiteSpace: "pre-wrap", fontFamily: "inherit" }}>{m.thinking}</pre>
                </details>
              )}
              {m.role === "assistant" ? (() => {
                const { cleanText, chips, showFilesCard, showNotesCard } = parseDocStudioDirectives(m.text);
                const isLatest = i === visibleMessages.length - 1;
                return (
                  <>
                    <MarkdownText text={cleanText} baseDir={thread?.workspacePath} />
                    {IS_PRO_EDITION && isLatest && !busy && (chips.length > 0 || showFilesCard || showNotesCard) && (
                      <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
                        {chips.length > 0 && (
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                            {chips.map((chip) => (
                              <button
                                key={chip}
                                type="button"
                                onClick={() => {
                                  if (chip.toLowerCase() === "other") {
                                    setInput("Other: ");
                                  } else {
                                    sendQuickText(chip);
                                  }
                                }}
                                style={{
                                  padding: "5px 10px",
                                  borderRadius: 999,
                                  border: "1px solid var(--x-border-strong)",
                                  background: "var(--x-l0)",
                                  color: "var(--x-text)",
                                  fontSize: 12,
                                  cursor: "pointer",
                                }}
                              >
                                {chip}
                              </button>
                            ))}
                          </div>
                        )}
                        {showFilesCard && (
                          <div
                            style={{
                              padding: 10,
                              borderRadius: 10,
                              border: "1px solid var(--x-border)",
                              background: "var(--x-l0)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                            }}
                          >
                            <div style={{ fontSize: 12, fontWeight: 600 }}>
                              Attach or Scan Input Files (Multi-File)
                            </div>
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                              <button
                                type="button"
                                onClick={() => void attachFile()}
                                style={{ padding: "5px 10px", fontSize: 12 }}
                              >
                                Browse Files
                              </button>
                              <button
                                type="button"
                                onClick={() => onOpenApp("scanner")}
                                style={{ padding: "5px 10px", fontSize: 12 }}
                              >
                                PDF Scanner
                              </button>
                            </div>
                          </div>
                        )}
                        {showNotesCard && (
                          <div
                            style={{
                              padding: 10,
                              borderRadius: 10,
                              border: "1px solid var(--x-border)",
                              background: "var(--x-l0)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 6,
                            }}
                          >
                            <div style={{ fontSize: 12, fontWeight: 600 }}>
                              Additional Notes / Special Requirements (Optional)
                            </div>
                            <textarea
                              value={docStudioNotes}
                              onChange={(e) => setDocStudioNotes(e.target.value)}
                              placeholder="Add special instructions, focus points, word limits, or leave blank..."
                              rows={2}
                              style={{ fontSize: 12, padding: 6, width: "100%", resize: "vertical" }}
                            />
                            <div style={{ display: "flex", justifyContent: "flex-end" }}>
                              <button
                                type="button"
                                onClick={() => {
                                  const notes = docStudioNotes.trim();
                                  setDocStudioNotes("");
                                  sendQuickText(
                                    notes
                                      ? `Additional notes: ${notes}\n\nPlease generate the full document now.`
                                      : "No additional notes. Please generate the full document now.",
                                  );
                                }}
                                style={{ padding: "6px 12px", fontSize: 12, fontWeight: 600 }}
                              >
                                Generate Document
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })() : (
                m.text
              )}
              {m.verificationWarning && (
                <div
                  style={{
                    marginTop: 6,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "3px 8px",
                    borderRadius: 6,
                    fontSize: 11,
                    fontWeight: 600,
                    background: "rgba(251, 188, 4, 0.16)",
                    color: "var(--x-warn)",
                    border: "1px solid rgba(251, 188, 4, 0.45)",
                  }}
                >
                  <span>⚠ Belum Terverifikasi:</span>
                  <span style={{ fontWeight: 400 }}>
                    {m.verificationWarning.replace(/^Belum terverifikasi:\s*/i, "")}
                  </span>
                </div>
              )}
            </div>
          ),
        )}
        </div>
        {showScrollToBottom && (
          <button
            type="button"
            onClick={scrollToBottom}
            title="Ke baris percakapan paling terakhir"
            aria-label="Scroll to bottom"
            style={{
              position: "absolute",
              right: 14,
              bottom: 14,
              zIndex: 15,
              width: 34,
              height: 34,
              borderRadius: "50%",
              padding: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "var(--x-l3)",
              color: "var(--x-text)",
              border: "1px solid var(--x-border-strong)",
              boxShadow: "0 4px 12px rgba(0,0,0,0.28)",
              cursor: "pointer",
            }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="12" y1="5" x2="12" y2="19" />
              <polyline points="19 12 12 19 5 12" />
            </svg>
          </button>
        )}
      </div>
      {(busy || runningBgTasks.length > 0) && (
        <div
          style={{
            marginTop: 4,
            padding: "4px 8px",
            borderRadius: 8,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border)",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <span
              style={{
                fontSize: 12,
                color: "var(--x-text-2)",
                fontWeight: 500,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                minWidth: 0,
              }}
              title={runningBgTasks[0]?.output ? runningBgTasks[0].output.slice(-800) : undefined}
            >
              {busy
                ? activeToolName === "wait_background_tasks" && runningBgTasks.length > 0
                  ? `⏳ Running in background: ${runningBgTasks[0].label} (${formatElapsed(runningBgTasks[0].elapsed_s)})`
                  : activeToolName
                    ? `Running ${activeToolName.replace(/_/g, " ")}…`
                    : "Thinking…"
                : `⏳ Running in background: ${runningBgTasks[0].label} (${formatElapsed(runningBgTasks[0].elapsed_s)})`}
            </span>
            {liveProgress && (
              <button
                type="button"
                onClick={() => setShowLiveLog((v) => !v)}
                title={showLiveLog ? "Hide log" : "Show log"}
                aria-label={showLiveLog ? "Hide log" : "Show log"}
                aria-expanded={showLiveLog}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  padding: "2px 6px",
                  flexShrink: 0,
                  background: "transparent",
                  border: "none",
                  color: "var(--x-text-2)",
                  cursor: "pointer",
                }}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  style={{
                    transform: showLiveLog ? "rotate(180deg)" : "none",
                    transition: "transform 0.12s",
                  }}
                >
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            )}
          </div>
          {showLiveLog && liveProgress && (
            <pre
              style={{
                margin: "6px 0 0",
                fontSize: 11,
                color: "var(--x-text)",
                height: 110,
                overflow: "auto",
                whiteSpace: "pre-wrap",
              }}
            >
              {liveProgress}
            </pre>
          )}
        </div>
      )}
      {pinnedStepsWidget && (
        <div
          style={{
            marginTop: 6,
            padding: "8px 10px",
            borderRadius: 10,
            background: "var(--x-l2)",
            border: "1px solid var(--x-border-strong)",
            flexShrink: 0,
          }}
        >
          <StepsCard widget={pinnedStepsWidget} pinned={true} onTogglePin={() => setStepsPinned(false)} />
        </div>
      )}
      {queuedPrompts.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 4, marginTop: 6 }}>
          {queuedPrompts.map((q, idx) => (
            <div
              key={idx}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "4px 10px",
                borderRadius: 8,
                background: "var(--x-l3)",
                border: "1px solid var(--x-border-strong)",
                fontSize: 12,
                color: "var(--x-info)",
              }}
            >
              <span style={{ fontWeight: 600, color: "var(--x-info)" }}>Queued #{idx + 1}:</span>
              <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{q}</span>
              <button
                onClick={() => removeQueuedPrompt(idx)}
                style={{ padding: "0 6px", fontSize: 11, background: "transparent", border: "none", color: "var(--x-text-2)", cursor: "pointer" }}
                title="Cancel queued prompt"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <div
        style={{
          marginTop: 8,
          flexShrink: 0,
          border: "1px solid var(--x-border-strong)",
          borderRadius: 18,
          background: "var(--x-l1)",
          padding: "8px 10px",
          position: "relative",
        }}
      >
        {input.startsWith("/") && !input.includes(" ") && slashCommands.length > 0 && (
          <div
            style={{
              position: "absolute",
              left: 10,
              right: 10,
              bottom: "calc(100% + 4px)",
              background: "var(--x-l2)",
              border: "1px solid var(--x-border-strong)",
              borderRadius: 10,
              padding: 4,
              zIndex: 40,
              maxHeight: 180,
              overflowY: "auto",
            }}
          >
            {slashCommands
              .filter((c) => c.name.toLowerCase().startsWith(input.toLowerCase()))
              .map((c) => (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => {
                    setInput(`${c.name} `);
                    textareaRef.current?.focus();
                  }}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    width: "100%",
                    textAlign: "left",
                    background: "transparent",
                    border: "none",
                    color: "var(--x-text)",
                    padding: "5px 8px",
                    borderRadius: 6,
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                >
                  <strong style={{ color: "var(--x-info)" }}>{c.name}</strong>
                  <span style={{ color: "var(--x-text-2)", marginLeft: 10 }}>{c.description}</span>
                </button>
              ))}
          </div>
        )}
        {pendingImages.length > 0 && (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
            {pendingImages.map((img, idx) => (
              <div key={idx} style={{ position: "relative", display: "inline-block" }}>
                <img
                  src={`data:${img.mime_type};base64,${img.data_base64}`}
                  alt={img.name || "pasted"}
                  style={{ width: 56, height: 56, borderRadius: 8, objectFit: "cover", border: "1px solid var(--x-border-strong)" }}
                />
                <button
                  onClick={() => setPendingImages((prev) => prev.filter((_, i) => i !== idx))}
                  title="Remove image"
                  style={{
                    position: "absolute",
                    top: -6,
                    right: -6,
                    width: 18,
                    height: 18,
                    borderRadius: "50%",
                    border: "1px solid var(--x-border-strong)",
                    background: "var(--x-l2)",
                    color: "var(--x-text)",
                    fontSize: 10,
                    lineHeight: 1,
                    padding: 0,
                    cursor: "pointer",
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
        <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: "none" }}
            onChange={(e) => {
              if (e.target.files) appendImageFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <div ref={attachMenuRef} style={{ position: "relative", flexShrink: 0 }}>
            <button
              type="button"
              onClick={() => setShowAttachMenu((v) => !v)}
              title="Attach file, image, camera, PDF Scanner, or Document Studio"
              aria-label="Open attachment menu"
              style={{
                width: 34,
                height: 34,
                borderRadius: "50%",
                border: "none",
                background: "var(--x-info)",
                color: "#fff",
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            {showAttachMenu && (
              <div
                style={{
                  position: "absolute",
                  bottom: "100%",
                  left: 0,
                  marginBottom: 10,
                  width: 288,
                  padding: 12,
                  borderRadius: 16,
                  background: "var(--x-l2)",
                  border: "1px solid var(--x-border-strong)",
                  boxShadow: "var(--x-shadow-pop)",
                  display: "grid",
                  gridTemplateColumns: "repeat(3, 1fr)",
                  gap: 8,
                  zIndex: 50,
                }}
              >
                {[
                  {
                    label: "File",
                    tint: "#F4511E",
                    path: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8",
                    onClick: () => void attachFile(),
                  },
                  {
                    label: "Images",
                    tint: "#0F9D58",
                    path: "M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM21 15l-5-5L5 21",
                    onClick: () => imageInputRef.current?.click(),
                  },
                  {
                    label: "Camera",
                    tint: "#1A73E8",
                    path: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
                    onClick: () => onOpenApp("camera"),
                  },
                  {
                    label: "PDF Scanner",
                    tint: "#4A90E2",
                    path: "M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M4 12h16",
                    onClick: () => onOpenApp("scanner"),
                  },
                  {
                    label: "Document Studio",
                    tint: "#8E24AA",
                    path: "M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z",
                    onClick: () => void send(undefined, "Use Document Studio"),
                  },
                ].map((item) => (
                  <button
                    key={item.label}
                    type="button"
                    onClick={() => {
                      setShowAttachMenu(false);
                      item.onClick();
                    }}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      alignItems: "center",
                      gap: 6,
                      padding: "8px 4px",
                      borderRadius: 12,
                      border: "none",
                      background: "transparent",
                      color: "var(--x-text)",
                      cursor: "pointer",
                    }}
                  >
                    <span
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: "50%",
                        background: `${item.tint}24`,
                        color: item.tint,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d={item.path} />
                      </svg>
                    </span>
                    <span style={{ fontSize: 11, lineHeight: 1.2, textAlign: "center" }}>{item.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <textarea
            ref={textareaRef}
            rows={1}
            style={{
              flex: 1,
              resize: "none",
              border: "none",
              background: "transparent",
              color: "var(--x-text)",
              outline: "none",
              fontFamily: "inherit",
              fontSize: 14,
              lineHeight: `${PROMPT_LINE_HEIGHT}px`,
              padding: "3px 0",
              maxHeight: PROMPT_MAX_HEIGHT,
            }}
            value={input}
            onChange={(e) => {
              historyNavRef.current = null;
              setInput(e.target.value);
            }}
            onPaste={(e) => {
              const items = e.clipboardData?.files;
              if (items && items.length > 0) {
                const hasImage = Array.from(items).some((f) => f.type.startsWith("image/"));
                if (hasImage) {
                  e.preventDefault();
                  appendImageFiles(items);
                }
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
                return;
              }
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                const el = e.currentTarget;
                const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
                const nav = historyNavRef.current;
                const prompts = getThreadPromptHistory();
                if (e.key === "ArrowUp") {
                  // Only hijack the key once the caret is already at the very start (or we're
                  // already browsing history) — otherwise let it move the cursor as normal.
                  if (nav === null && !atStart) return;
                  if (prompts.length === 0) return;
                  e.preventDefault();
                  const nextIndex = nav === null ? prompts.length - 1 : Math.max(0, nav.index - 1);
                  historyNavRef.current = { index: nextIndex, draft: nav?.draft ?? input };
                  const recalled = prompts[nextIndex];
                  setInput(recalled);
                  requestAnimationFrame(() => el.setSelectionRange(recalled.length, recalled.length));
                } else {
                  if (nav === null) return;
                  e.preventDefault();
                  if (nav.index >= prompts.length - 1) {
                    historyNavRef.current = null;
                    setInput(nav.draft);
                    requestAnimationFrame(() => el.setSelectionRange(nav.draft.length, nav.draft.length));
                  } else {
                    const nextIndex = nav.index + 1;
                    historyNavRef.current = { index: nextIndex, draft: nav.draft };
                    const recalled = prompts[nextIndex];
                    setInput(recalled);
                    requestAnimationFrame(() => el.setSelectionRange(recalled.length, recalled.length));
                  }
                }
              }
            }}
            placeholder={busy ? "Type a follow-up prompt (will queue)..." : "Ask the agent to do something..."}
          />
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            marginTop: 6,
            paddingLeft: 34,
            fontSize: 12,
            color: "var(--x-text-2)",
          }}
        >
          <div ref={modelMenuRef} style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => setModelMenuOpen((o) => !o)}
              title="Switch available local or cloud model"
              style={{
                background: "transparent",
                border: "none",
                color: "var(--x-text-2)",
                fontSize: 12,
                padding: "2px 4px",
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              <span>{modelLabel}</span>
              <span style={{ fontSize: 10 }}>▾</span>
            </button>
            {modelMenuOpen && (
              <div
                style={{
                  position: "absolute",
                  bottom: "100%",
                  left: 0,
                  marginBottom: 6,
                  minWidth: 230,
                  maxHeight: 260,
                  overflowY: "auto",
                  zIndex: 40,
                  padding: 6,
                  borderRadius: 8,
                  background: "var(--x-l1)",
                  border: "1px solid var(--x-border-strong)",
                  boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 2,
                }}
              >
                {modelChoices.length === 0 ? (
                  <div style={{ fontSize: 12, color: "var(--x-muted)", padding: "6px 8px" }}>
                    No installed/configured models found.
                  </div>
                ) : (
                  modelChoices.map((c) => {
                    const active = c.provider === llmConfig.provider && c.model === (llmConfig.model || c.model);
                    return (
                      <button
                        key={`${c.provider}:${c.model}`}
                        type="button"
                        onClick={() => {
                          saveLlmConfig(c.provider, c.model);
                          setModelMenuOpen(false);
                        }}
                        style={{
                          textAlign: "left",
                          background: active ? "var(--x-l3)" : "transparent",
                          border: "none",
                          borderRadius: 6,
                          color: "var(--x-text)",
                          padding: "6px 8px",
                          fontSize: 12,
                          cursor: "pointer",
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 10,
                        }}
                      >
                        <span>
                          {c.provider} · {c.model}
                        </span>
                        <span style={{ fontSize: 10, color: "var(--x-muted)", textTransform: "uppercase" }}>{c.kind}</span>
                      </button>
                    );
                  })
                )}
              </div>
            )}
          </div>
          <button
            onClick={() => setMode((m) => (m === "auto" ? "manual" : "auto"))}
            title={
              mode === "auto"
                ? "Auto: tools run automatically. Click to switch to Manual approval."
                : "Manual: asks approval before running bash, file edits, or launching apps."
            }
            style={{
              background: "transparent",
              border: "1px solid var(--x-border-strong)",
              borderRadius: 10,
              color: mode === "auto" ? "var(--x-success)" : "var(--x-warn)",
              fontSize: 11,
              padding: "2px 8px",
              cursor: "pointer",
            }}
          >
            {mode === "auto" ? "Auto" : "Manual"}
          </button>
          <button
            onClick={() => setPlanMode((p) => !p)}
            title="Plan mode: read-only exploration and step-by-step planning before editing"
            style={{
              background: planMode ? "#26374f" : "transparent",
              border: "1px solid var(--x-border-strong)",
              borderRadius: 10,
              color: planMode ? "var(--x-info)" : "var(--x-text-2)",
              fontSize: 11,
              padding: "2px 8px",
              cursor: "pointer",
            }}
          >
            {planMode ? "Plan: ON" : "Plan"}
          </button>
          {(contextUsage.chars > 0 || contextUsage.tokens > 0) && (
            <span style={{ fontSize: 11, color: "var(--x-muted)" }} title="Context usage">
              {contextUsage.tokens > 0
                ? `${contextUsage.tokens} tok`
                : `Ctx ${Math.min(100, Math.round((contextUsage.chars / 36000) * 100))}%`}
            </span>
          )}

          <span style={{ flex: 1 }} />

          <MicButton disabled={busy} onText={(text) => setInput((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text))} />
          <button
            onClick={() => setVoiceOpen(true)}
            disabled={busy || voiceOpen}
            title="Voice mode: talk with the Assistant hands-free"
            aria-label="Voice mode"
            style={{
              width: 28,
              height: 28,
              borderRadius: "50%",
              border: "1px solid var(--x-border-strong)",
              background: voiceOpen ? "#4f8cff" : "transparent",
              color: "var(--x-text)",
              cursor: busy || voiceOpen ? "default" : "pointer",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <line x1="4" y1="10" x2="4" y2="14" />
              <line x1="8" y1="6" x2="8" y2="18" />
              <line x1="12" y1="3" x2="12" y2="21" />
              <line x1="16" y1="7" x2="16" y2="17" />
              <line x1="20" y1="10" x2="20" y2="14" />
            </svg>
          </button>
          {voiceOpen && (
            <VoiceMode
              onTurn={(text, onTextDelta) => sendRef.current({ text, onTextDelta })}
              onStopReply={stop}
              onClose={() => setVoiceOpen(false)}
            />
          )}

          {busy && (
            <button
              onClick={stop}
              title="Stop"
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                border: "none",
                background: "#a33",
                color: "white",
                cursor: "pointer",
                fontSize: 12,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              ■
            </button>
          )}
          <button
            onClick={() => void send()}
            disabled={!input.trim()}
            title={busy ? "Queue follow-up prompt" : "Send"}
            style={{
              width: 28,
              height: 28,
              borderRadius: "50%",
              border: "none",
              background: !input.trim() ? "var(--x-l4)" : "#2b6cb0",
              color: "white",
              cursor: !input.trim() ? "default" : "pointer",
              fontSize: 14,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            ↑
          </button>
        </div>
      </div>
    </div>
  );
}
