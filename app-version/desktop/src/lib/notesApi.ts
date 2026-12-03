/** Keep notes (title-bar popup), stored per XMANDE user in agent-core. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export const NOTE_COLORS = ["default", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "gray"] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

export interface Note {
  id: string;
  title: string;
  text: string;
  color: NoteColor;
  pinned: boolean;
  created_at: number;
  updated_at: number;
}

export async function listNotes(query?: string): Promise<Note[]> {
  const qs = query?.trim() ? `?q=${encodeURIComponent(query.trim())}` : "";
  return parseJsonOrThrow<Note[]>(await agentFetch(`${AGENT_BASE}/notes${qs}`));
}

export async function createNote(note: { title: string; text: string; color?: NoteColor; pinned?: boolean }): Promise<Note> {
  const res = await agentFetch(`${AGENT_BASE}/notes`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(note),
  });
  return parseJsonOrThrow<Note>(res);
}

export async function updateNote(
  id: string,
  changes: Partial<Pick<Note, "title" | "text" | "color" | "pinned">>,
): Promise<Note> {
  const res = await agentFetch(`${AGENT_BASE}/notes/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(changes),
  });
  return parseJsonOrThrow<Note>(res);
}

export async function deleteNote(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/notes/${encodeURIComponent(id)}`, { method: "DELETE" }));
}
