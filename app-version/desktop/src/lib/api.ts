/** Thin clients for the local agent-core server and the xone_server social backend. */

import { getOpenAppsContext } from "./appContextBridge";
import { IS_PRO_EDITION } from "./edition";

export const AGENT_BASE = `http://127.0.0.1:${
  typeof window !== "undefined" && window.xone?.agentPort ? window.xone.agentPort : 8765
}`;
export const SERVER_BASE =
  localStorage.getItem("xone.serverUrl") ||
  import.meta.env.VITE_SERVER_URL ||
  "https://xmande.com";

const DEVICE_ID_STORAGE_KEY = "xone.deviceId";

/** Persistent per-installation device identifier for multi-device usage telemetry. */
export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return "unknown";
  }
}

/** fetch() to agent-core with the per-launch access token it requires (see electron/main.ts). */
let agentLoginToken: string | null = null;

/** The signed-in user's XMANDE login token. agent-core asks xone_server whose it is and
 * serves only that user's Telegram, email, tasks and expenses — it no longer takes a
 * user_id the caller names. Set on sign-in, cleared on sign-out (App.tsx). */
export function setAgentLoginToken(token: string | null): void {
  agentLoginToken = token;
}

export function agentFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("X-XMANDE-Token", window.xone.agentToken);
  if (agentLoginToken) headers.set("Authorization", `Bearer ${agentLoginToken}`);
  return fetch(url, { ...init, headers });
}

export interface AuthSession {
  token: string;
  userId: number;
  username: string;
  /** Missing on sessions saved before this field existed; may be a "tg:<id>" placeholder. */
  phoneNumber?: string;
}

export async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

export interface TokenResponse {
  access_token: string;
  user_id: number;
  username: string;
  phone_number: string;
}

export function toSession(data: TokenResponse): AuthSession {
  return { token: data.access_token, userId: data.user_id, username: data.username, phoneNumber: data.phone_number };
}

export interface RequestOtpResult {
  sent: boolean;
  dev_otp: string | null;
}

/** WhatsApp-style phone auth: no password. There is no SMS gateway yet, so the
 * server returns the code directly as `dev_otp` instead of sending it by SMS. */
export async function requestOtp(phoneNumber: string): Promise<RequestOtpResult> {
  const res = await fetch(`${SERVER_BASE}/auth/request-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_number: phoneNumber }),
  });
  return parseJsonOrThrow<RequestOtpResult>(res);
}

export async function verifyOtp(
  phoneNumber: string,
  otp: string,
  username?: string,
): Promise<AuthSession> {
  const res = await fetch(`${SERVER_BASE}/auth/verify-otp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone_number: phoneNumber, otp, username: username || null }),
  });
  return toSession(await parseJsonOrThrow<TokenResponse>(res));
}

// --- "Login with Telegram" (optional alternative to phone+OTP above, served by
// xone_server's own small Telegram bot — unrelated to the Telethon-based
// Telegram app further down, which is a different, per-user integration). ---

export async function authTelegramConfigured(): Promise<boolean> {
  const res = await fetch(`${SERVER_BASE}/auth/telegram/configured`);
  const data = await parseJsonOrThrow<{ configured: boolean }>(res);
  return data.configured;
}

export interface AuthTelegramStart {
  session_id: string;
  deep_link: string;
}

export async function authTelegramStart(): Promise<AuthTelegramStart> {
  const res = await fetch(`${SERVER_BASE}/auth/telegram/start`, { method: "POST" });
  return parseJsonOrThrow<AuthTelegramStart>(res);
}

export interface AuthTelegramPoll {
  status: "pending" | "verified" | "expired";
  phone_number?: string | null;
  telegram_id?: number | null;
  suggested_username?: string | null;
}

export async function authTelegramPoll(sessionId: string): Promise<AuthTelegramPoll> {
  const res = await fetch(`${SERVER_BASE}/auth/telegram/poll?session_id=${encodeURIComponent(sessionId)}`);
  return parseJsonOrThrow<AuthTelegramPoll>(res);
}

export async function authTelegramFinish(sessionId: string, username?: string): Promise<AuthSession> {
  const res = await fetch(`${SERVER_BASE}/auth/telegram/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: sessionId, username: username || null }),
  });
  return toSession(await parseJsonOrThrow<TokenResponse>(res));
}

export interface ContactItem {
  id: number;
  username: string;
  phone_number: string;
  display_name: string;
}

export async function listContacts(token: string): Promise<ContactItem[]> {
  const res = await fetch(`${SERVER_BASE}/contacts`, { headers: { Authorization: `Bearer ${token}` } });
  return parseJsonOrThrow<ContactItem[]>(res);
}

export async function addContact(
  token: string,
  phoneNumber: string,
  displayName?: string,
): Promise<ContactItem> {
  const res = await fetch(`${SERVER_BASE}/contacts/add`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ phone_number: phoneNumber, display_name: displayName || null }),
  });
  return parseJsonOrThrow<ContactItem>(res);
}

export async function deleteContact(token: string, id: number): Promise<void> {
  const res = await fetch(`${SERVER_BASE}/contacts/${id}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  await parseJsonOrThrow(res);
}
export interface ImportContactsResult {
  added: ContactItem[];
  already_saved: number;
  not_on_xone: number;
}

/** Bulk-matches an externally-sourced address book (e.g. telegramContacts()
 * below) against XMANDE's own users by phone number, auto-saving any match. */
export async function importContacts(
  token: string,
  contacts: { phone_number: string; name?: string }[],
): Promise<ImportContactsResult> {
  const res = await fetch(`${SERVER_BASE}/contacts/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ contacts }),
  });
  return parseJsonOrThrow<ImportContactsResult>(res);
}

export interface MailItem {
  id: number;
  sender: string;
  recipient: string;
  subject: string;
  body: string;
  created_at: string;
  read: boolean;
}

export async function fetchInbox(token: string): Promise<MailItem[]> {
  const res = await fetch(`${SERVER_BASE}/mail/inbox`, { headers: { Authorization: `Bearer ${token}` } });
  return parseJsonOrThrow<MailItem[]>(res);
}

export async function fetchSent(token: string): Promise<MailItem[]> {
  const res = await fetch(`${SERVER_BASE}/mail/sent`, { headers: { Authorization: `Bearer ${token}` } });
  return parseJsonOrThrow<MailItem[]>(res);
}

export async function sendMail(
  token: string,
  to: string,
  subject: string,
  body: string,
): Promise<MailItem> {
  const res = await fetch(`${SERVER_BASE}/mail/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to, subject, body }),
  });
  return parseJsonOrThrow<MailItem>(res);
}

export interface ChatEnvelope {
  type: "message" | "error";
  id?: number;
  from?: string;
  to?: string;
  content?: string;
  created_at?: string;
  detail?: string;
}

export async function fetchChatHistory(token: string, peer: string): Promise<ChatEnvelope[]> {
  const res = await fetch(`${SERVER_BASE}/chat/history/${encodeURIComponent(peer)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return parseJsonOrThrow<ChatEnvelope[]>(res);
}

export function openChatSocket(token: string): WebSocket {
  return new WebSocket(`${SERVER_BASE.replace("http", "ws")}/ws/chat?token=${encodeURIComponent(token)}`);
}

/** Sends one chat message over a short-lived socket (for the Assistant's send_chat_message
 * tool, which doesn't keep a ChatView connection open). Resolves once the server echoes
 * the message back, confirming it was persisted and delivered. */
export function sendChatMessageOnce(token: string, to: string, content: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ws = openChatSocket(token);
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error("Timed out waiting for the server to confirm the message."));
    }, 8000);
    ws.onopen = () => ws.send(JSON.stringify({ to, content }));
    ws.onmessage = (ev) => {
      const data = JSON.parse(ev.data as string) as ChatEnvelope;
      clearTimeout(timeout);
      ws.close();
      if (data.type === "error") reject(new Error(data.detail ?? "Failed to send message"));
      else resolve();
    };
    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error("Chat connection failed"));
    };
  });
}

export function openCallSocket(token: string, roomId: string): WebSocket {
  return new WebSocket(
    `${SERVER_BASE.replace("http", "ws")}/ws/call/${encodeURIComponent(roomId)}?token=${encodeURIComponent(token)}`,
  );
}

export async function fetchIceServers(token: string): Promise<RTCIceServer[]> {
  try {
    const res = await fetch(`${SERVER_BASE}/rtc/ice-servers`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return [{ urls: "stun:stun.l.google.com:19302" }];
    const data = (await res.json()) as { ice_servers?: RTCIceServer[] };
    return data.ice_servers?.length ? data.ice_servers : [{ urls: "stun:stun.l.google.com:19302" }];
  } catch {
    return [{ urls: "stun:stun.l.google.com:19302" }];
  }
}

// --- Agent (local-only) ---

export type AgentEvent =
  | { event_type: "TextDelta"; text: string }
  | { event_type: "ThinkingDelta"; text: string }
  | {
      event_type: "ToolCallEvent";
      tool_call: { id: string; name: string; arguments: Record<string, unknown> };
    }
  | { event_type: "ToolProgressEvent"; tool_call_id: string; tool_name: string; chunk: string }
  | { event_type: "ToolResultEvent"; tool_call_id: string; tool_name: string; result: string }
  | {
      event_type: "ApprovalRequestEvent";
      approval_id: string;
      tool_name: string;
      arguments: Record<string, unknown>;
    }
  | {
      event_type: "AskQuestionEvent";
      question_id: string;
      questions: Array<{ question: string; options: string[]; multi_select?: boolean }>;
    }
  | { event_type: "SecretRequestEvent"; request_id: string; label: string; reason: string; purpose: string }
  | { event_type: "FileDiffEvent"; checkpoint_id: string; path: string; diff: string }
  | { event_type: "UsageEvent"; input_tokens: number; output_tokens: number; context_chars: number }
  | { event_type: "InjectedPromptEvent"; content: string }
  | { event_type: "Done"; stop_reason: string; error?: string | null; unverified?: boolean; verification_warning?: string | null };

export interface ChatImageAttachment {
  data_base64: string;
  mime_type: string;
  name?: string;
}

export interface AgentChatMessage {
  role: "user" | "assistant" | "system" | "tool";
  content: string;
  images?: ChatImageAttachment[];
}

export const DEFAULT_LLM_PROVIDER = IS_PRO_EDITION ? "xone_pro" : "ollama";
export const DEFAULT_LLM_MODEL = IS_PRO_EDITION ? "xone-pro-default" : "qwen2.5:3b";

const LLM_PROVIDER_KEY = "xone.llmProvider";
const LLM_MODEL_KEY = "xone.llmModel";
export const LLM_CONFIG_EVENT = "xone-llm-config-changed";

export interface LlmConfig {
  provider: string;
  model: string | null;
}

export function loadLlmConfig(): LlmConfig {
  let provider = localStorage.getItem(LLM_PROVIDER_KEY) || DEFAULT_LLM_PROVIDER;
  let savedModel = localStorage.getItem(LLM_MODEL_KEY);
  if (IS_PRO_EDITION && !["xone_pro", "ollama", "lmstudio", "custom"].includes(provider)) {
    provider = DEFAULT_LLM_PROVIDER;
    savedModel = DEFAULT_LLM_MODEL;
  }
  if (savedModel !== null) {
    return { provider, model: savedModel || null };
  }
  return {
    provider,
    model: provider === DEFAULT_LLM_PROVIDER ? DEFAULT_LLM_MODEL : null,
  };
}

export function saveLlmConfig(provider: string, model: string | null): void {
  localStorage.setItem(LLM_PROVIDER_KEY, provider);
  localStorage.setItem(LLM_MODEL_KEY, model ?? "");
  window.dispatchEvent(new Event(LLM_CONFIG_EVENT));
}

export async function streamAgentChat(
  params: {
    provider?: string;
    model?: string | null;
    history: AgentChatMessage[];
    message: string;
    images?: ChatImageAttachment[];
    cwd?: string | null;
    approval_mode?: "auto" | "manual";
    plan_mode?: boolean;
    thread_id?: string;
    /** Voice mode: the reply will be read aloud, so the Assistant answers in a spoken style. */
    voice?: boolean;
    signal?: AbortSignal;
  },
  onEvent: (event: AgentEvent) => void,
): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      provider: params.provider ?? DEFAULT_LLM_PROVIDER,
      model: params.model ?? null,
      history: params.history,
      message: params.message,
      images: params.images ?? [],
      open_apps: getOpenAppsContext(),
      cwd: params.cwd ?? null,
      approval_mode: params.approval_mode ?? "auto",
      plan_mode: params.plan_mode ?? false,
      thread_id: params.thread_id ?? "default",
      voice: params.voice ?? false,
    }),
    signal: params.signal,
  });
  if (!res.body) throw new Error("No response body from agent server");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIndex = buffer.indexOf("\n\n");
    while (sepIndex !== -1) {
      const rawEvent = buffer.slice(0, sepIndex);
      buffer = buffer.slice(sepIndex + 2);
      const line = rawEvent.split("\n").find((l) => l.startsWith("data: "));
      if (line) onEvent(JSON.parse(line.slice("data: ".length)) as AgentEvent);
      sepIndex = buffer.indexOf("\n\n");
    }
  }
}

/** Drops a follow-up message into a thread's turn that's still running (if any), so the model
 * can react between tool rounds instead of waiting for the whole in-progress turn to finish.
 * Harmless to call when nothing is running — the message just sits until the next turn starts. */
export async function injectPrompt(threadId: string, message: string): Promise<void> {
  await agentFetch(`${AGENT_BASE}/chat/inject`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ thread_id: threadId, message }),
  });
}

export interface BackgroundTaskInfo {
  task_id: string;
  kind: string;
  label: string;
  status: string;
  exit_code: number | null;
  output: string;
  error: string | null;
  elapsed_s: number;
}

/** Running background tasks (a simulation, a long build, ...) for a thread — polled to show a
 * persistent "still running" indicator that survives past the chat turn that started it. */
export async function fetchRunningBackgroundTasks(threadId: string): Promise<BackgroundTaskInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/chat/background_tasks?thread_id=${encodeURIComponent(threadId)}`);
  const data = await parseJsonOrThrow<{ tasks: BackgroundTaskInfo[] }>(res);
  return data.tasks;
}

export interface ProviderInfo {
  name: string;
  kind: "cloud" | "local";
  requires_api_key: boolean;
  default_model: string;
  implemented?: boolean;
}

export async function fetchProviders(): Promise<ProviderInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/providers`);
  return parseJsonOrThrow<ProviderInfo[]>(res);
}

export async function generateThreadTitle(params: {
  provider: string;
  model?: string | null;
  userMessage: string;
  assistantMessage: string;
}): Promise<string> {
  try {
    const res = await agentFetch(`${AGENT_BASE}/title`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: params.provider,
        model: params.model ?? null,
        user_message: params.userMessage,
        assistant_message: params.assistantMessage,
      }),
    });
    const data = await parseJsonOrThrow<{ title: string }>(res);
    return (data.title || "").trim();
  } catch {
    return "";
  }
}

export interface OllamaModelsResponse {
  available: boolean;
  models: string[];
  base_url: string;
}

export async function fetchOllamaModels(): Promise<OllamaModelsResponse> {
  const res = await agentFetch(`${AGENT_BASE}/providers/ollama/models`);
  return parseJsonOrThrow<OllamaModelsResponse>(res);
}

export async function pullOllamaModel(model: string): Promise<{ status: string; model: string }> {
  const res = await agentFetch(`${AGENT_BASE}/providers/ollama/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model }),
  });
  return parseJsonOrThrow<{ status: string; model: string }>(res);
}

export async function agentApiKeyStatus(provider: string): Promise<boolean> {
  const res = await agentFetch(`${AGENT_BASE}/settings/api-key/${provider}/status`);
  const data = await parseJsonOrThrow<{ configured: boolean }>(res);
  return data.configured;
}

export async function saveAgentApiKey(provider: string, apiKey: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/settings/api-key`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, api_key: apiKey }),
  });
  await parseJsonOrThrow(res);
}

export async function clearAgentApiKey(provider: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/settings/api-key/${encodeURIComponent(provider)}`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res);
}

export async function fetchProviderUrl(provider: string): Promise<string | null> {
  const res = await agentFetch(`${AGENT_BASE}/settings/provider-url/${provider}`);
  const data = await parseJsonOrThrow<{ base_url: string | null }>(res);
  return data.base_url;
}

export async function saveProviderUrl(provider: string, baseUrl: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/settings/provider-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, base_url: baseUrl }),
  });
  await parseJsonOrThrow(res);
}
// --- Terminal (local-only, non-interactive) ---

export interface ExecResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timed_out: boolean;
}

export async function getAvailableShells(): Promise<{ platform: string; wsl_available: boolean }> {
  const res = await agentFetch(`${AGENT_BASE}/exec/shells`);
  return parseJsonOrThrow<{ platform: string; wsl_available: boolean }>(res);
}

export async function execCommand(
  command: string,
  timeoutS = 30,
  cwd?: string | null,
  shell?: "powershell" | "wsl" | null,
): Promise<ExecResult> {
  const res = await agentFetch(`${AGENT_BASE}/exec`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, timeout_s: timeoutS, cwd: cwd || null, shell: shell || null }),
  });
  return parseJsonOrThrow<ExecResult>(res);
}

// --- Filesystem (local-only; backs Explorer and the Markdown app) ---

export interface FsEntry {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_at: number;
}

export interface FsListResult {
  path: string;
  parent: string | null;
  entries: FsEntry[];
}

export async function fsList(path?: string): Promise<FsListResult> {
  const qs = path ? `?path=${encodeURIComponent(path)}` : "";
  const res = await agentFetch(`${AGENT_BASE}/fs/list${qs}`);
  return parseJsonOrThrow<FsListResult>(res);
}

export interface FsDrive {
  name: string;
  path: string;
}

export async function fsDrives(): Promise<FsDrive[]> {
  const res = await agentFetch(`${AGENT_BASE}/fs/drives`);
  return parseJsonOrThrow<FsDrive[]>(res);
}

export async function fsDelete(path: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/fs/item?path=${encodeURIComponent(path)}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}
export async function fsRead(
  path: string,
  encoding: "utf-8" | "base64" = "utf-8",
): Promise<{ path: string; content: string }> {
  const res = await agentFetch(`${AGENT_BASE}/fs/read?path=${encodeURIComponent(path)}&encoding=${encoding}`);
  return parseJsonOrThrow<{ path: string; content: string }>(res);
}

// --- Telegram (local-only; agent-core holds the logged-in Telethon session) ---

export interface TelegramStatus {
  configured: boolean;
  logged_in: boolean;
}

export async function telegramStatus(): Promise<TelegramStatus> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/status`);
  return parseJsonOrThrow<TelegramStatus>(res);
}

export async function saveTelegramCredentials(apiId: string, apiHash: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ api_id: apiId, api_hash: apiHash }),
  });
  await parseJsonOrThrow(res);
}
export async function telegramLogout(): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/logout`, { method: "POST" });
  await parseJsonOrThrow(res);
}
export async function telegramSendCode(phone: string): Promise<{ phone_code_hash: string; session: string }> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/auth/send_code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone }),
  });
  return parseJsonOrThrow(res);
}

export interface TelegramSignInResult {
  status: "ok" | "needs_password";
  session?: string;
  username?: string;
  first_name?: string;
}

export async function telegramSignIn(params: {
  session: string;
  phone?: string;
  code?: string;
  phone_code_hash?: string;
  password?: string;
}): Promise<TelegramSignInResult> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/auth/sign_in`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow<TelegramSignInResult>(res);
}

export interface TelegramQrStart {
  qr_id: string;
  url: string;
  qr_svg_data_url: string;
}

export async function telegramQrStart(): Promise<TelegramQrStart> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/auth/qr/start`, { method: "POST" });
  return parseJsonOrThrow<TelegramQrStart>(res);
}

export interface TelegramQrPoll {
  status: "pending" | "ok" | "needs_password" | "expired" | "error";
  session?: string | null;
  error?: string | null;
}

export async function telegramQrPoll(qrId: string): Promise<TelegramQrPoll> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/auth/qr/poll?qr_id=${encodeURIComponent(qrId)}`);
  return parseJsonOrThrow<TelegramQrPoll>(res);
}

export async function telegramQrCancel(qrId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/auth/qr/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ qr_id: qrId }),
  });
  await parseJsonOrThrow(res);
}
export interface TelegramDialog {
  id: number;
  name: string;
  kind: "user" | "group" | "channel";
  unread_count: number;
  last_message: string | null;
  last_date: string | null;
}

export async function telegramDialogs(): Promise<TelegramDialog[]> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/dialogs`);
  return parseJsonOrThrow<TelegramDialog[]>(res);
}

export interface TelegramMessage {
  id: number;
  text: string;
  out: boolean;
  date: string | null;
  sender_id: number | null;
}

export async function telegramMessages(dialogId: number): Promise<TelegramMessage[]> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/messages?dialog_id=${dialogId}`);
  return parseJsonOrThrow<TelegramMessage[]>(res);
}

export interface TelegramContact {
  name: string;
  phone: string;
}

export async function telegramContacts(): Promise<TelegramContact[]> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/contacts`);
  return parseJsonOrThrow<TelegramContact[]>(res);
}

export async function telegramSend(params: {
  dialogId?: number;
  to?: string;
  text: string;
}): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/telegram/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      dialog_id: params.dialogId ?? null,
      to: params.to ?? null,
      text: params.text,
    }),
  });
  await parseJsonOrThrow(res);
}

// --- WhatsApp (Meta Business Cloud API; the user brings their own credentials) ---

export interface WhatsAppStatus {
  configured: boolean;
  display_phone_number: string;
}

export async function whatsappStatus(): Promise<WhatsAppStatus> {
  const res = await agentFetch(`${AGENT_BASE}/whatsapp/status`);
  return parseJsonOrThrow<WhatsAppStatus>(res);
}

export async function saveWhatsAppCredentials(creds: {
  phoneNumberId: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  displayPhoneNumber?: string;
}): Promise<WhatsAppStatus> {
  const res = await agentFetch(`${AGENT_BASE}/whatsapp/credentials`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      phone_number_id: creds.phoneNumberId,
      access_token: creds.accessToken,
      app_secret: creds.appSecret,
      verify_token: creds.verifyToken,
      display_phone_number: creds.displayPhoneNumber ?? "",
    }),
  });
  return parseJsonOrThrow<WhatsAppStatus>(res);
}

export async function disconnectWhatsApp(): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/whatsapp/credentials`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}

export interface WhatsAppMessage {
  id: string;
  from: string;
  text: string;
  received_at: number;
}

export async function whatsappMessages(contact?: string): Promise<WhatsAppMessage[]> {
  const qs = contact ? `?contact=${encodeURIComponent(contact)}` : "";
  const res = await agentFetch(`${AGENT_BASE}/whatsapp/messages${qs}`);
  return parseJsonOrThrow<WhatsAppMessage[]>(res);
}

export async function whatsappSend(params: { to: string; text: string }): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/whatsapp/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: params.to, text: params.text }),
  });
  await parseJsonOrThrow(res);
}
export async function fsWrite(
  path: string,
  content: string,
  encoding: "utf-8" | "base64" = "utf-8",
): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/fs/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, content, encoding }),
  });
  await parseJsonOrThrow(res);
}
// --- Tasks (agent-core; the Assistant's add_task/complete_task share this list) ---

export interface TaskItem {
  id: string;
  title: string;
  notes: string;
  due: string | null;
  done: boolean;
  reminded: boolean;
  created_at: number;
}

export async function listTasks(): Promise<TaskItem[]> {
  const res = await agentFetch(`${AGENT_BASE}/tasks`);
  return parseJsonOrThrow<TaskItem[]>(res);
}

export async function createTask(title: string, due: string | null, notes = ""): Promise<TaskItem> {
  const res = await agentFetch(`${AGENT_BASE}/tasks`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, due, notes }),
  });
  return parseJsonOrThrow<TaskItem>(res);
}

export async function updateTask(
  id: string,
  changes: Partial<Pick<TaskItem, "title" | "notes" | "done" | "reminded">> & { due?: string; clear_due?: boolean },
): Promise<TaskItem> {
  const res = await agentFetch(`${AGENT_BASE}/tasks/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...changes }),
  });
  return parseJsonOrThrow<TaskItem>(res);
}

export async function deleteTask(id: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/tasks/${id}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}
// --- Expenses ---

export interface ExpenseItem {
  id: string;
  amount: number;
  category: string;
  note: string;
  date: string;
  created_at: number;
}

export interface ExpenseSummary {
  month: string;
  total: number;
  count: number;
  by_category: Record<string, number>;
}

export async function listExpenses(month: string): Promise<ExpenseItem[]> {
  const res = await agentFetch(`${AGENT_BASE}/expenses?month=${month}`);
  return parseJsonOrThrow<ExpenseItem[]>(res);
}

export async function expenseSummary(month: string): Promise<ExpenseSummary> {
  const res = await agentFetch(`${AGENT_BASE}/expenses/summary?month=${month}`);
  return parseJsonOrThrow<ExpenseSummary>(res);
}

export async function createExpense(
  input: { amount: number; category: string; note: string; date: string },
): Promise<ExpenseItem> {
  const res = await agentFetch(`${AGENT_BASE}/expenses`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...input }),
  });
  return parseJsonOrThrow<ExpenseItem>(res);
}

export async function deleteExpense(id: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/expenses/${id}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}
// --- Email (the user's real account(s) over IMAP/SMTP or Gmail OAuth, held by agent-core) ---
// A user can connect more than one account; every call below acts on one specific
// `accountId` (from listEmailAccounts), never an implicit "the" account.

export interface EmailAccountInfo {
  id: string;
  address: string;
  provider: string;
  imap_host: string;
}

export interface EmailAccountsResponse {
  accounts: EmailAccountInfo[];
  presets: string[];
}

export interface EmailSummary {
  uid: string;
  from_name: string;
  from_address: string;
  subject: string;
  date: string;
  unread: boolean;
}

export interface EmailFull extends EmailSummary {
  to: string;
  message_id: string;
  body: string;
  attachments: string[];
}

export async function listEmailAccounts(): Promise<EmailAccountsResponse> {
  const res = await agentFetch(`${AGENT_BASE}/email/accounts`);
  return parseJsonOrThrow<EmailAccountsResponse>(res);
}

export async function connectEmailAccount(
  account: {
    provider: string;
    address: string;
    password: string;
    imap_host?: string;
    imap_port?: number;
    smtp_host?: string;
    smtp_port?: number;
  },
): Promise<EmailAccountInfo> {
  const res = await agentFetch(`${AGENT_BASE}/email/accounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...account }),
  });
  return parseJsonOrThrow<EmailAccountInfo>(res);
}
export async function disconnectEmailAccount(accountId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/email/accounts/${encodeURIComponent(accountId)}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}
export async function listEmails(
  accountId: string,
  opts: { query?: string; unreadOnly?: boolean } = {},
): Promise<EmailSummary[]> {
  const qs = new URLSearchParams({ limit: "40" });
  if (opts.query) qs.set("query", opts.query);
  if (opts.unreadOnly) qs.set("unread_only", "true");
  const res = await agentFetch(`${AGENT_BASE}/email/accounts/${encodeURIComponent(accountId)}/messages?${qs}`);
  return parseJsonOrThrow<EmailSummary[]>(res);
}

export async function readEmail(accountId: string, uid: string): Promise<EmailFull> {
  const res = await agentFetch(
    `${AGENT_BASE}/email/accounts/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(uid)}`,
  );
  return parseJsonOrThrow<EmailFull>(res);
}

export async function sendEmail(
  accountId: string,
  msg: { to: string; subject: string; body: string; inReplyTo?: string | null },
): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/email/accounts/${encodeURIComponent(accountId)}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ to: msg.to, subject: msg.subject, body: msg.body, in_reply_to: msg.inReplyTo ?? null }),
  });
  await parseJsonOrThrow(res);
}
// --- Speech-to-text, OCR, weather, spreadsheets ---

export async function transcribeStatus(): Promise<{ model: string; downloaded: boolean }> {
  const res = await agentFetch(`${AGENT_BASE}/transcribe/status`);
  return parseJsonOrThrow(res);
}

/** `fast` trades a little accuracy for speed (voice conversations). */
export async function transcribeAudio(
  audio: Blob,
  opts: { language?: string; fast?: boolean } = {},
): Promise<{ text: string; language: string }> {
  const qs = new URLSearchParams();
  if (opts.language) qs.set("language", opts.language);
  if (opts.fast) qs.set("fast", "true");
  const query = qs.toString();
  const res = await agentFetch(`${AGENT_BASE}/transcribe${query ? `?${query}` : ""}`, {
    method: "POST",
    headers: { "Content-Type": audio.type || "audio/webm" },
    body: audio,
  });
  return parseJsonOrThrow(res);
}

export async function ttsStatus(language?: string): Promise<{ language: string; voice: string; downloaded: boolean }> {
  const qs = language ? `?language=${encodeURIComponent(language)}` : "";
  const res = await agentFetch(`${AGENT_BASE}/tts/status${qs}`);
  return parseJsonOrThrow(res);
}

/** The text spoken aloud (WAV), synthesized locally by agent-core (Piper). */
export async function speak(text: string, language?: string, signal?: AbortSignal): Promise<Blob> {
  const res = await agentFetch(`${AGENT_BASE}/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language: language ?? null }),
    signal,
  });
  if (!res.ok) await parseJsonOrThrow(res);
  return res.blob();
}

export async function ocrImage(image: Blob): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/ocr`, {
    method: "POST",
    headers: { "Content-Type": image.type || "application/octet-stream" },
    body: image,
  });
  return (await parseJsonOrThrow<{ text: string }>(res)).text;
}

export async function weatherText(location: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/weather?location=${encodeURIComponent(location)}`);
  return (await parseJsonOrThrow<{ text: string }>(res)).text;
}

export type SheetCell = string | number | boolean;

export async function readSheet(path: string): Promise<{ name: string; rows: SheetCell[][] }[]> {
  const res = await agentFetch(`${AGENT_BASE}/sheet/read?path=${encodeURIComponent(path)}`);
  return (await parseJsonOrThrow<{ sheets: { name: string; rows: SheetCell[][] }[] }>(res)).sheets;
}

export async function writeSheet(path: string, rows: SheetCell[][], sheetName = "Sheet1"): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/sheet/write`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path, rows, sheet_name: sheetName }),
  });
  await parseJsonOrThrow(res);
}

export async function importOfficeToMarkdown(path: string): Promise<{ markdown: string }> {
  const res = await agentFetch(`${AGENT_BASE}/documents/import-markdown`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  return parseJsonOrThrow<{ markdown: string }>(res);
}

export async function importOfficeToPdf(path: string): Promise<{ pdf_base64?: string; html?: string; engine: string }> {
  const res = await agentFetch(`${AGENT_BASE}/documents/import-pdf`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  return parseJsonOrThrow<{ pdf_base64?: string; html?: string; engine: string }>(res);
}
// --- Browser bridge (long-poll commands from agent-core to the live <webview>) ---

export interface BrowserBridgeCommand {
  id: string;
  action: "read_page" | "list_form_fields" | "fill_form" | string;
  payload: Record<string, unknown>;
}

export async function browserNextCommand(signal?: AbortSignal): Promise<BrowserBridgeCommand | null> {
  const res = await agentFetch(`${AGENT_BASE}/browser/commands/next?wait_s=25`, { signal });
  const data = await parseJsonOrThrow<{ command: BrowserBridgeCommand | null }>(res);
  return data.command;
}

export async function browserSubmitResult(
  commandId: string,
  payload: { ok: boolean; result?: unknown; error?: string },
): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/browser/commands/${encodeURIComponent(commandId)}/result`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ok: payload.ok,
      result: payload.result ?? null,
      error: payload.error ?? null,
    }),
  });
  await parseJsonOrThrow(res);
}

// --- MCP Servers (per-user connectors managed by agent-core) ---

export interface McpToolSummary {
  name: string;
  description: string;
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport: "stdio" | "http";
  enabled: boolean;
  command: string;
  args: string[];
  env_keys: string[];
  url: string;
  header_keys: string[];
  status: "connected" | "disconnected" | "disabled" | "error";
  error: string | null;
  tools: McpToolSummary[];
}

export interface McpServerInput {
  id?: string;
  name: string;
  transport: "stdio" | "http";
  enabled?: boolean;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  connect?: boolean;
}

export async function listMcpServers(): Promise<McpServerInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/mcp/servers`);
  return parseJsonOrThrow<McpServerInfo[]>(res);
}

export async function saveMcpServer(input: McpServerInput): Promise<McpServerInfo> {
  const res = await agentFetch(`${AGENT_BASE}/mcp/servers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow<McpServerInfo>(res);
}

export async function toggleMcpServer(serverId: string, enabled: boolean): Promise<McpServerInfo> {
  const res = await agentFetch(`${AGENT_BASE}/mcp/servers/${encodeURIComponent(serverId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  return parseJsonOrThrow<McpServerInfo>(res);
}

export async function reconnectMcpServer(serverId: string): Promise<McpServerInfo> {
  const res = await agentFetch(`${AGENT_BASE}/mcp/servers/${encodeURIComponent(serverId)}/reconnect`, {
    method: "POST",
  });
  return parseJsonOrThrow<McpServerInfo>(res);
}

export async function deleteMcpServer(serverId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/mcp/servers/${encodeURIComponent(serverId)}`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res);
}

// --- Hardware Actuators (Printers, WIA Scanners, LAN QR Mobile Companion) ---

export interface DevicePrinterInfo {
  name: string;
  driver_name: string;
  port_name: string;
  is_default: boolean;
  status: string;
}

export interface DeviceScannerInfo {
  device_id: string;
  name: string;
  manufacturer: string;
}

export interface DeviceScanResult {
  path: string;
  filename: string;
  data_url: string;
  ocr_text: string | null;
}

export interface MobilePairingInfo {
  active: boolean;
  connected?: boolean;
  device_name?: string;
  url: string;
  port: number;
  qr_svg_data_url: string;
}

export type MobilePairingMode = "scan" | "camera" | "qr" | "voice";

export interface MobileInboxItem {
  id: string;
  mode: MobilePairingMode;
  filename: string;
  path: string;
  mime_type: string;
  created_at: number;
  data_url: string;
}

export async function listDevicePrinters(): Promise<DevicePrinterInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/devices/printers`);
  const data = await parseJsonOrThrow<{ printers: DevicePrinterInfo[] }>(res);
  return data.printers;
}

export async function printDeviceFile(filePath: string, printerName?: string | null): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/devices/print`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ file_path: filePath, printer_name: printerName || null }),
  });
  const data = await parseJsonOrThrow<{ message: string }>(res);
  return data.message;
}

export async function listDeviceScanners(): Promise<DeviceScannerInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/devices/scanners`);
  const data = await parseJsonOrThrow<{ scanners: DeviceScannerInfo[] }>(res);
  return data.scanners;
}

export type ScanFilterMode = "original" | "clean_color" | "grayscale" | "bw";
export type ScanPageSize = "auto" | "a4" | "letter";

export interface ScanDetectResult {
  detected: boolean;
  corners: [number, number][];
  width: number;
  height: number;
}

export interface ScanProcessResult {
  data_url: string;
  width: number;
  height: number;
}

export async function detectScanCorners(dataUrl: string): Promise<ScanDetectResult> {
  const res = await agentFetch(`${AGENT_BASE}/devices/scan/detect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data_url: dataUrl }),
  });
  return parseJsonOrThrow<ScanDetectResult>(res);
}

export async function processScanImage(params: {
  data_url: string;
  corners?: [number, number][];
  rotate_deg?: number;
  filter_mode?: ScanFilterMode;
  dpi?: number;
  page_size?: ScanPageSize;
}): Promise<ScanProcessResult> {
  const res = await agentFetch(`${AGENT_BASE}/devices/scan/process`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  return parseJsonOrThrow<ScanProcessResult>(res);
}

export async function scanFromDevice(deviceId?: string | null, runOcr = false): Promise<DeviceScanResult> {
  const res = await agentFetch(`${AGENT_BASE}/devices/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ device_id: deviceId || null, run_ocr: runOcr }),
  });
  return parseJsonOrThrow<DeviceScanResult>(res);
}

export async function getMobilePairingStatus(): Promise<MobilePairingInfo> {
  const res = await agentFetch(`${AGENT_BASE}/mobile/pairing/status`);
  return parseJsonOrThrow<MobilePairingInfo>(res);
}

export async function startMobilePairing(mode: MobilePairingMode = "scan"): Promise<MobilePairingInfo> {
  const res = await agentFetch(`${AGENT_BASE}/mobile/pairing/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  return parseJsonOrThrow<MobilePairingInfo>(res);
}

export async function stopMobilePairing(): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/mobile/pairing/stop`, { method: "POST" });
  await parseJsonOrThrow(res);
}

export async function triggerMobileCapture(mode: MobilePairingMode = "scan"): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/mobile/pairing/trigger`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  await parseJsonOrThrow(res);
}

export async function listMobileInbox(mode?: MobilePairingMode): Promise<MobileInboxItem[]> {
  const qs = mode ? `?mode=${encodeURIComponent(mode)}` : "";
  const res = await agentFetch(`${AGENT_BASE}/mobile/inbox${qs}`);
  const data = await parseJsonOrThrow<{ items: MobileInboxItem[] }>(res);
  return data.items;
}

export async function deleteMobileInboxItem(itemId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/mobile/inbox/${encodeURIComponent(itemId)}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}

export interface AdbPairingInfo {
  active: boolean;
  serial: string;
  port: number;
  usb_url: string;
  opened_on_phone: boolean;
  qr_svg_data_url: string;
}

export interface SerialPortInfo {
  port: string;
  description: string;
}

export async function pairAdbMobile(mode: MobilePairingMode = "scan"): Promise<AdbPairingInfo> {
  const res = await agentFetch(`${AGENT_BASE}/devices/adb/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode, open_browser: true }),
  });
  return parseJsonOrThrow<AdbPairingInfo>(res);
}

export async function listSerialPorts(): Promise<SerialPortInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/devices/serial`);
  const data = await parseJsonOrThrow<{ ports: SerialPortInfo[] }>(res);
  return data.ports;
}

export async function sendSerialData(
  port: string,
  data: string,
  baudRate = 9600,
): Promise<{ port: string; baud_rate: number; sent: string; response: string }> {
  const res = await agentFetch(`${AGENT_BASE}/devices/serial/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ port, data, baud_rate: baudRate }),
  });
  return parseJsonOrThrow(res);
}

// --- SSH Workstations (Remote Heavy-Task Actuators) ---

export interface WorkstationInfo {
  id: string;
  name: string;
  host: string;
  username: string;
  port: number;
  os_type: "auto" | "linux" | "windows";
  identity_file: string;
  capabilities: string;
  default_workdir: string;
  worker_url: string;
  worker_configured?: boolean;
}

export interface WorkstationInput {
  id?: string;
  name: string;
  host?: string;
  username?: string;
  port?: number;
  os_type?: "auto" | "linux" | "windows";
  identity_file?: string;
  capabilities?: string;
  default_workdir?: string;
  worker_url?: string;
  worker_token?: string;
}

export interface WorkerJobInfo {
  id: string;
  command: string;
  cwd: string | null;
  status: "running" | "completed" | "failed" | "cancelled";
  pid: number | null;
  exit_code: number | null;
  started_at: number;
  finished_at: number | null;
  log_tail?: string;
}

export interface WorkerHardwareInfo {
  hostname: string;
  os: string;
  cpu_count: number | null;
  gpus: string[];
  python: string;
}

export interface WorkstationProbeResult {
  reachable: boolean;
  exit_code: number | null;
  summary: string;
  duration_s: number;
}

export interface WorkstationRunResult {
  exit_code: number | null;
  stdout: string;
  stderr: string;
  timed_out?: boolean;
  duration_s: number;
}

export interface LocalWorkerStatus {
  active: boolean;
  name?: string;
  url?: string;
  port?: number;
  token?: string;
  qr_payload?: string;
  qr_svg_data_url?: string;
  jobs_count?: number;
  hardware?: {
    hostname?: string;
    os?: string;
    arch?: string;
    cpu_cores?: number;
    ram_gb?: number | null;
    gpu?: string;
  };
}

export async function getLocalWorkerStatus(): Promise<LocalWorkerStatus> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/local-worker/status`);
  return parseJsonOrThrow<LocalWorkerStatus>(res);
}

export async function startLocalWorker(): Promise<LocalWorkerStatus> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/local-worker/start`, { method: "POST" });
  return parseJsonOrThrow<LocalWorkerStatus>(res);
}

export async function stopLocalWorker(): Promise<LocalWorkerStatus> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/local-worker/stop`, { method: "POST" });
  return parseJsonOrThrow<LocalWorkerStatus>(res);
}

export async function listWorkstations(): Promise<WorkstationInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/workstations`);
  const data = await parseJsonOrThrow<{ workstations: WorkstationInfo[] }>(res);
  return data.workstations;
}

export async function saveWorkstation(input: WorkstationInput): Promise<WorkstationInfo> {
  const res = await agentFetch(`${AGENT_BASE}/workstations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow<WorkstationInfo>(res);
}

export async function deleteWorkstation(wsId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}

export async function probeWorkstation(wsId: string): Promise<WorkstationProbeResult> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/probe`, { method: "POST" });
  return parseJsonOrThrow<WorkstationProbeResult>(res);
}

export async function runOnWorkstation(
  wsId: string,
  command: string,
  cwd?: string | null,
  timeoutS = 120,
): Promise<WorkstationRunResult> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, cwd: cwd || null, timeout_s: timeoutS }),
  });
  return parseJsonOrThrow<WorkstationRunResult>(res);
}

export async function transferWorkstationFile(
  wsId: string,
  direction: "upload" | "download",
  localPath: string,
  remotePath: string,
): Promise<WorkstationRunResult> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/transfer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ direction, local_path: localPath, remote_path: remotePath }),
  });
  return parseJsonOrThrow<WorkstationRunResult>(res);
}

export async function probeWorkstationWorker(wsId: string): Promise<WorkerHardwareInfo> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/worker/probe`, {
    method: "POST",
  });
  return parseJsonOrThrow<WorkerHardwareInfo>(res);
}

export async function submitWorkstationJob(
  wsId: string,
  command: string,
  cwd?: string | null,
): Promise<WorkerJobInfo> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/worker/jobs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, cwd: cwd || null }),
  });
  return parseJsonOrThrow<WorkerJobInfo>(res);
}

export async function listWorkstationJobs(wsId: string): Promise<WorkerJobInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/worker/jobs`);
  const data = await parseJsonOrThrow<{ jobs: WorkerJobInfo[] }>(res);
  return data.jobs;
}

export async function getWorkstationJob(wsId: string, jobId: string): Promise<WorkerJobInfo> {
  const res = await agentFetch(
    `${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/worker/jobs/${encodeURIComponent(jobId)}`,
  );
  return parseJsonOrThrow<WorkerJobInfo>(res);
}

export async function cancelWorkstationJob(wsId: string, jobId: string): Promise<WorkerJobInfo> {
  const res = await agentFetch(
    `${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/worker/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST" },
  );
  return parseJsonOrThrow<WorkerJobInfo>(res);
}

export async function downloadWorkstationJobFile(
  wsId: string,
  jobId: string,
  remotePath: string,
  localPath: string,
): Promise<{ saved_to: string; bytes: number }> {
  const res = await agentFetch(
    `${AGENT_BASE}/workstations/${encodeURIComponent(wsId)}/worker/jobs/${encodeURIComponent(jobId)}/download`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ remote_path: remotePath, local_path: localPath }),
    },
  );
  return parseJsonOrThrow<{ saved_to: string; bytes: number }>(res);
}

// --- Smart Home (Home Assistant + MQTT) ---

export interface SmartHomeConfigInfo {
  ha_url: string;
  mqtt_host: string;
  mqtt_port: number;
  mqtt_username: string;
  ha_configured: boolean;
  mqtt_configured: boolean;
  mqtt_has_password: boolean;
}

export interface SmartHomeEntity {
  entity_id: string;
  domain: string;
  state: string;
  friendly_name: string;
  attributes: Record<string, unknown>;
  last_changed?: string;
}

export async function getSmartHomeConfig(): Promise<SmartHomeConfigInfo> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/config`);
  return parseJsonOrThrow<SmartHomeConfigInfo>(res);
}

export async function saveSmartHomeConfig(input: {
  ha_url: string;
  ha_token?: string | null;
  mqtt_host: string;
  mqtt_port: number;
  mqtt_username: string;
  mqtt_password?: string | null;
}): Promise<SmartHomeConfigInfo> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow<SmartHomeConfigInfo>(res);
}

export async function listSmartHomeStates(domain?: string): Promise<SmartHomeEntity[]> {
  const qs = domain ? `?domain=${encodeURIComponent(domain)}` : "";
  const res = await agentFetch(`${AGENT_BASE}/smarthome/ha/states${qs}`);
  const data = await parseJsonOrThrow<{ entities: SmartHomeEntity[] }>(res);
  return data.entities;
}

export async function callSmartHomeService(
  domain: string,
  service: string,
  entityId?: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/ha/service`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ domain, service, entity_id: entityId ?? null, data }),
  });
  await parseJsonOrThrow(res);
}

export async function probeMqttBroker(): Promise<{ connected: boolean; broker: string; latency_s: number }> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/mqtt/probe`, { method: "POST" });
  return parseJsonOrThrow(res);
}

export async function publishMqttMessage(
  topic: string,
  payload: string,
  retain = false,
): Promise<{ published: boolean; broker: string; topic: string; payload: string }> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/mqtt/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic, payload, retain }),
  });
  return parseJsonOrThrow(res);
}

// --- Experience & Actuator Priority Memory ---

export interface ActuatorExperienceItem {
  category: string;
  target_id: string;
  label: string;
  success_count: number;
  fail_count: number;
  last_used_at: number;
  last_success_at: number | null;
  last_context: string;
}

export async function listActuatorExperience(): Promise<ActuatorExperienceItem[]> {
  const res = await agentFetch(`${AGENT_BASE}/experience`);
  const data = await parseJsonOrThrow<{ items: ActuatorExperienceItem[] }>(res);
  return data.items;
}

export async function clearActuatorExperience(category?: string, targetId?: string): Promise<void> {
  const params = new URLSearchParams();
  if (category) params.set("category", category);
  if (targetId) params.set("target_id", targetId);
  const qs = params.toString() ? `?${params.toString()}` : "";
  const res = await agentFetch(`${AGENT_BASE}/experience${qs}`, { method: "DELETE" });
  await parseJsonOrThrow(res);
}

// --- Living Contact Profiles ---

export interface ContactProfileItem {
  id: string;
  display_name: string;
  phone_number: string;
  extra_phones?: string[];
  xone_username: string;
  email: string;
  emails?: string[];
  telegram: string;
  whatsapp: string;
  city?: string;
  organization: string;
  role: string;
  language?: string;
  preferred_channel: string;
  tags: string[];
  fields: Record<string, string>;
  notes: string;
  last_topic: string;
  last_interaction_at: number | null;
  updated_at: number;
}

export interface ContactProfileInput {
  id?: string;
  display_name?: string;
  phone_number?: string;
  extra_phones?: string[];
  xone_username?: string;
  email?: string;
  emails?: string[];
  telegram?: string;
  whatsapp?: string;
  city?: string;
  organization?: string;
  role?: string;
  language?: string;
  preferred_channel?: string;
  tags?: string[];
  fields?: Record<string, string>;
  notes?: string;
  last_topic?: string;
  record_interaction?: boolean;
}

export async function listContactProfiles(query?: string): Promise<ContactProfileItem[]> {
  const qs = query ? `?q=${encodeURIComponent(query)}` : "";
  const res = await agentFetch(`${AGENT_BASE}/contacts/profiles${qs}`);
  const data = await parseJsonOrThrow<{ profiles: ContactProfileItem[] }>(res);
  return data.profiles;
}

export async function upsertContactProfile(input: ContactProfileInput): Promise<ContactProfileItem> {
  const res = await agentFetch(`${AGENT_BASE}/contacts/profiles`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow<ContactProfileItem>(res);
}

export async function deleteContactProfile(profileId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/contacts/profiles/${encodeURIComponent(profileId)}`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res);
}

// --- Dynamic User Profile ---

export interface UserProfileData {
  display_name: string;
  phone_number: string;
  email: string;
  role: string;
  organization: string;
  city: string;
  language: string;
  preferences: string[];
  fields: Record<string, string>;
  notes: string;
  updated_at: number;
}

export async function getUserProfile(): Promise<UserProfileData> {
  const res = await agentFetch(`${AGENT_BASE}/user-profile`);
  return parseJsonOrThrow<UserProfileData>(res);
}

export async function updateUserProfile(patch: Partial<UserProfileData>): Promise<UserProfileData> {
  const res = await agentFetch(`${AGENT_BASE}/user-profile`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return parseJsonOrThrow<UserProfileData>(res);
}

export async function syncUserProfileFromTelegram(): Promise<UserProfileData> {
  const res = await agentFetch(`${AGENT_BASE}/user-profile/sync-telegram`, { method: "POST" });
  return parseJsonOrThrow<UserProfileData>(res);
}

export interface MemoryEntryItem {
  id: string;
  topic: string;
  content: string;
  scope: "global" | "workspace";
  workspace_path?: string;
  updated_at: number;
}

export async function listMemories(cwd?: string | null, scope: "all" | "global" | "workspace" = "all"): Promise<{ entries: MemoryEntryItem[] }> {
  const params = new URLSearchParams({ scope });
  if (cwd) params.set("cwd", cwd);
  const res = await agentFetch(`${AGENT_BASE}/memory/entries?${params.toString()}`);
  return parseJsonOrThrow<{ entries: MemoryEntryItem[] }>(res);
}

export async function saveMemoryEntry(payload: {
  topic: string;
  content: string;
  scope?: "auto" | "global" | "workspace";
  cwd?: string | null;
}): Promise<MemoryEntryItem> {
  const res = await agentFetch(`${AGENT_BASE}/memory/entries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return parseJsonOrThrow<MemoryEntryItem>(res);
}

export async function deleteMemoryEntry(
  topicOrId: string,
  scope: "all" | "global" | "workspace" = "global",
  cwd?: string | null,
): Promise<{ removed: number }> {
  const params = new URLSearchParams({ scope });
  if (cwd) params.set("cwd", cwd);
  const res = await agentFetch(`${AGENT_BASE}/memory/entries/${encodeURIComponent(topicOrId)}?${params.toString()}`, {
    method: "DELETE",
  });
  return parseJsonOrThrow<{ removed: number }>(res);
}

export async function getGlobalInstructions(): Promise<{ path: string; content: string }> {
  const res = await agentFetch(`${AGENT_BASE}/memory/instructions`);
  return parseJsonOrThrow<{ path: string; content: string }>(res);
}

export async function saveGlobalInstructions(content: string): Promise<{ status: string; path: string }> {
  const res = await agentFetch(`${AGENT_BASE}/memory/instructions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  return parseJsonOrThrow<{ status: string; path: string }>(res);
}

export async function syncThreadMemory(thread: {
  id: string;
  title: string;
  workspacePath: string;
  updatedAt: number;
  history: AgentChatMessage[];
}): Promise<void> {
  try {
    await agentFetch(`${AGENT_BASE}/memory/threads/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: thread.id,
        title: thread.title,
        workspace_path: thread.workspacePath,
        updated_at: thread.updatedAt,
        history: thread.history,
      }),
    });
  } catch {
    // Non-fatal: thread index sync is best-effort.
  }
}

export async function approveToolCall(payload: {
  approval_id: string;
  approved: boolean;
  always?: boolean;
  thread_id?: string;
  tool_name?: string;
}): Promise<void> {
  await agentFetch(`${AGENT_BASE}/chat/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function answerAgentQuestion(question_id: string, answers: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await agentFetch(`${AGENT_BASE}/chat/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question_id, answers }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok?: boolean };
    return Boolean(data.ok);
  } catch {
    return false;
  }
}

/** Delivers a secret typed into request_secret's dedicated masked field — a separate request
 * from the normal chat send path, so it never becomes part of the conversation sent to the
 * model. Pass value: null when the user declined/closed the prompt instead of typing anything. */
export async function submitSecret(request_id: string, value: string | null): Promise<void> {
  await agentFetch(`${AGENT_BASE}/chat/secret`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_id, value }),
  });
}

export async function revertCheckpoint(checkpoint_id: string): Promise<{ reverted: string[] }> {
  const res = await agentFetch(`${AGENT_BASE}/checkpoints/revert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ checkpoint_id }),
  });
  return parseJsonOrThrow<{ reverted: string[] }>(res);
}

export interface SlashCommandInfo {
  name: string;
  description: string;
  source: string;
}

export async function listSlashCommands(cwd?: string | null): Promise<SlashCommandInfo[]> {
  const params = new URLSearchParams();
  if (cwd) params.set("cwd", cwd);
  const res = await agentFetch(`${AGENT_BASE}/commands?${params.toString()}`);
  const data = await parseJsonOrThrow<{ commands: SlashCommandInfo[] }>(res);
  return data.commands;
}

// App-level only (one Google OAuth Client ID for the whole installation) — see
// listGoogleAccounts for the user's own connected Google account(s).
export interface GoogleOAuthStatus {
  client_configured: boolean;
}

export interface GoogleAccountInfo {
  id: string;
  email: string;
  scopes: string[];
  gmail_enabled: boolean;
  drive_enabled: boolean;
}

export async function googleOAuthStatus(): Promise<GoogleOAuthStatus> {
  const res = await agentFetch(`${AGENT_BASE}/google/oauth/status`);
  return parseJsonOrThrow<GoogleOAuthStatus>(res);
}

export async function listGoogleAccounts(): Promise<GoogleAccountInfo[]> {
  const res = await agentFetch(`${AGENT_BASE}/google/oauth/accounts`);
  const data = await parseJsonOrThrow<{ accounts: GoogleAccountInfo[] }>(res);
  return data.accounts;
}

export async function saveGoogleOAuthConfig(clientId: string, clientSecret = ""): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/google/oauth/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret }),
  });
  await parseJsonOrThrow(res);
}

export async function startGoogleOAuth(): Promise<{ auth_url: string; redirect_uri: string }> {
  const res = await agentFetch(`${AGENT_BASE}/google/oauth/start`, { method: "POST" });
  return parseJsonOrThrow<{ auth_url: string; redirect_uri: string }>(res);
}

export async function disconnectGoogleAccount(accountId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/google/oauth/accounts/${encodeURIComponent(accountId)}`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res);
}

export interface PluginUiPanel {
  title: string;
  icon: string;
  entry: string;
  url: string;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  scope: "global" | "workspace" | "builtin";
  path: string;
  enabled: boolean;
  skills: string[];
  commands_dir: string | null;
  mcp_servers: Record<string, Record<string, unknown>>;
  ui_panel: PluginUiPanel | null;
}

export function pluginUiUrl(plugin: PluginInfo, cwd?: string | null): string | null {
  if (!plugin.ui_panel) return null;
  if (plugin.ui_panel.url) return plugin.ui_panel.url;
  if (!plugin.ui_panel.entry) return null;
  const rel = plugin.ui_panel.entry.replace(/^\/+/, "");
  const params = new URLSearchParams();
  if (typeof window !== "undefined" && window.xone?.agentToken) {
    params.set("token", window.xone.agentToken);
  }
  if (cwd) params.set("cwd", cwd);
  const qs = params.toString();
  return `${AGENT_BASE}/plugins/${encodeURIComponent(plugin.id)}/ui/${rel}${qs ? `?${qs}` : ""}`;
}

export async function listPlugins(cwd?: string | null): Promise<PluginInfo[]> {
  const params = new URLSearchParams();
  if (cwd) params.set("cwd", cwd);
  const qs = params.toString();
  const res = await agentFetch(`${AGENT_BASE}/plugins${qs ? `?${qs}` : ""}`);
  const data = await parseJsonOrThrow<{ plugins: PluginInfo[] }>(res);
  return data.plugins;
}

export async function togglePlugin(pluginId: string, enabled: boolean): Promise<{ id: string; enabled: boolean }> {
  const res = await agentFetch(`${AGENT_BASE}/plugins/${encodeURIComponent(pluginId)}/toggle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  return parseJsonOrThrow<{ id: string; enabled: boolean }>(res);
}

export async function installPluginFromFolder(sourcePath: string): Promise<PluginInfo> {
  const res = await agentFetch(`${AGENT_BASE}/plugins/install`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source_path: sourcePath }),
  });
  const data = await parseJsonOrThrow<{ plugin: PluginInfo }>(res);
  return data.plugin;
}

export async function uninstallPlugin(pluginId: string): Promise<void> {
  const res = await agentFetch(`${AGENT_BASE}/plugins/${encodeURIComponent(pluginId)}`, {
    method: "DELETE",
  });
  await parseJsonOrThrow(res);
}
