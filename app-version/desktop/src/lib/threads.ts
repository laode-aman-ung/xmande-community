/** Local-only persistence for Assistant conversation threads, scoped per workspace. */
import type { AgentChatMessage } from "./api";

export interface ThreadRecord {
  id: string;
  workspacePath: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  history: AgentChatMessage[];
  /** Optional rich UI messages (including inline app/tool widgets) restored when revisiting the thread. */
  displayMessages?: unknown[];
  /** Where the title came from: "auto" (a quick guess from the first prompt, still open to a better
   * AI title), "ai" (the AI named the topic) or "user" (renamed by hand: never changed again).
   * Missing on threads from before this existed: left alone. */
  titleSource?: "auto" | "ai" | "user";
}

const LEGACY_STORAGE_KEY = "xone.threads";
let activeUserId: number | null = null;

export function setActiveThreadsUser(userId: number | null): void {
  activeUserId = userId;
}

function storageKey(): string {
  return activeUserId !== null ? `xone.threads.u${activeUserId}` : LEGACY_STORAGE_KEY;
}

function loadAll(): ThreadRecord[] {
  const raw = localStorage.getItem(storageKey());
  if (!raw) return [];
  try {
    return JSON.parse(raw) as ThreadRecord[];
  } catch {
    return [];
  }
}

function saveAll(threads: ThreadRecord[]): void {
  localStorage.setItem(storageKey(), JSON.stringify(threads));
}

export function listAllThreads(): ThreadRecord[] {
  return loadAll().sort((a, b) => b.updatedAt - a.updatedAt);
}

export function listThreads(workspacePath: string): ThreadRecord[] {
  return loadAll()
    .filter((t) => t.workspacePath === workspacePath)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function createThread(workspacePath: string): ThreadRecord {
  const thread: ThreadRecord = {
    id: crypto.randomUUID(),
    workspacePath,
    title: "New thread",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    history: [],
  };
  const all = loadAll();
  all.push(thread);
  saveAll(all);
  return thread;
}

export function upsertThread(thread: ThreadRecord): void {
  const all = loadAll();
  const idx = all.findIndex((t) => t.id === thread.id);
  if (idx === -1) all.push(thread);
  else all[idx] = thread;
  saveAll(all);
}

export function deleteThread(id: string): void {
  saveAll(loadAll().filter((t) => t.id !== id));
}

export function getThread(id: string): ThreadRecord | null {
  return loadAll().find((t) => t.id === id) ?? null;
}

export function renameThread(id: string, title: string, source: "auto" | "ai" | "user" = "user"): ThreadRecord | null {
  const trimmed = title.trim();
  if (!trimmed) return null;
  const all = loadAll();
  const idx = all.findIndex((t) => t.id === id);
  if (idx === -1) return null;
  const updated: ThreadRecord = { ...all[idx], title: trimmed, titleSource: source };
  all[idx] = updated;
  saveAll(all);
  return updated;
}

export function duplicateThread(id: string): ThreadRecord | null {
  const all = loadAll();
  const src = all.find((t) => t.id === id);
  if (!src) return null;
  const now = Date.now();
  const copy: ThreadRecord = {
    ...src,
    id: crypto.randomUUID(),
    title: `${src.title} (copy)`,
    createdAt: now,
    updatedAt: now,
    history: src.history.map((m) => ({ ...m })),
  };
  all.push(copy);
  saveAll(all);
  return copy;
}

export function formatRelativeTime(ts: number): string {
  const minutes = Math.round((Date.now() - ts) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const FILLER_PREFIX_RE =
  /^(?:(?:hai|halo|hi|hello|hey|tolong|mohon|coba|bisa|bisakah|dapatkah|minta|bantu|bantuin|saya\s+(?:mau|ingin|butuh|perlu)|aku\s+(?:mau|ingin|butuh)|please|can\s+you|could\s+you|would\s+you|help\s+me(?:\s+to)?|i\s+(?:want|need)\s+to)\s+)+/i;

/** A quick title from the first prompt, shown until the AI names the topic: a few words, no "…". */
export function titleFromFirstMessage(history: AgentChatMessage[]): string {
  const firstUser = history.find((m) => m.role === "user");
  return firstUser ? titleFromText(firstUser.content) : "New thread";
}

export function titleFromText(content: string): string {
  let text = content
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/https?:\/\/\S+/g, "link")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "New thread";

  text = text.replace(FILLER_PREFIX_RE, "").trim();
  // Take first clause/sentence if it's already meaningful
  const firstClause = text.split(/[.!?\n;]+/)[0]?.trim() || text;
  const words = firstClause.split(" ").filter(Boolean);
  let short = words.slice(0, 5).join(" ");
  if (short.length > 30) {
    short = short.slice(0, 30).replace(/\s+\S*$/, "").trim();
  }
  short = short.replace(/[\s,:;\-–—]+$/, "");
  if (!short) return "New thread";
  return short.charAt(0).toUpperCase() + short.slice(1);
}
