/** Scheduled & proactive tasks and the Welcome briefing (agent-core, per XMANDE user). */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export type ScheduleKind = "daily" | "once" | "interval";

export interface Schedule {
  id: string;
  name: string;
  prompt: string;
  kind: ScheduleKind;
  time: string;
  days: number[];
  at: string;
  every_minutes: number;
  deliver: ("notification" | "telegram")[];
  until_reported: boolean;
  enabled: boolean;
  provider: string;
  model: string | null;
  next_run: string | null;
  last_run: string | null;
  last_result: string;
  last_ok: boolean | null;
  runs: number;
  /** "every day at 07:00" */
  when: string;
}

export interface InboxItem {
  id: string;
  schedule_id: string;
  name: string;
  text: string;
  ok: boolean;
  at: number;
}

export interface Briefing {
  spoken: string;
  highlights: string[];
  name: string;
  greeting: string;
  source: "ai" | "template";
  counts: { tasks: number; events: number; emails: number | null };
  tasks: { title: string; due: string | null }[];
  events: { time: string; title: string }[];
}

const post = async <T>(path: string, body?: unknown): Promise<T> =>
  parseJsonOrThrow<T>(
    await agentFetch(`${AGENT_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

export async function listSchedules(): Promise<Schedule[]> {
  return parseJsonOrThrow<Schedule[]>(await agentFetch(`${AGENT_BASE}/schedules`));
}

export const saveSchedule = (s: Partial<Schedule> & { prompt: string; kind: ScheduleKind }) => post<Schedule>("/schedules", s);

export async function deleteSchedule(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/schedules/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export const setScheduleEnabled = (id: string, enabled: boolean) => post<Schedule>(`/schedules/${encodeURIComponent(id)}/enabled`, { enabled });

export const runScheduleNow = (id: string) => post<{ posted: InboxItem | null }>(`/schedules/${encodeURIComponent(id)}/run`);

export async function scheduleInbox(since: number): Promise<InboxItem[]> {
  return parseJsonOrThrow<InboxItem[]>(await agentFetch(`${AGENT_BASE}/schedules/inbox?since=${since}`));
}

export const briefingToday = (req: { provider?: string; model?: string | null; events: { time: string; title: string }[]; language: string; name: string }) =>
  post<Briefing>("/briefing/today", req);
