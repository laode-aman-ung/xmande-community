/** Local-only persistence for Calendar events. Dates are "YYYY-MM-DD" strings. */

import { getUserItem, setUserItem } from "./userStorage";

export interface CalendarEvent {
  id: string;
  date: string;
  time: string | null;
  title: string;
  description: string;
  createdAt: number;
}

const STORAGE_KEY = "xone.calendarEvents";

function loadAll(): CalendarEvent[] {
  const raw = getUserItem(STORAGE_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as CalendarEvent[];
  } catch {
    return [];
  }
}

function saveAll(events: CalendarEvent[]): void {
  setUserItem(STORAGE_KEY, JSON.stringify(events));
}

export function listAllEvents(): CalendarEvent[] {
  return loadAll();
}

export function listEventsForDate(date: string): CalendarEvent[] {
  return loadAll()
    .filter((e) => e.date === date)
    .sort((a, b) => (a.time ?? "").localeCompare(b.time ?? ""));
}

export function createEvent(input: Omit<CalendarEvent, "id" | "createdAt">): CalendarEvent {
  const event: CalendarEvent = { ...input, id: crypto.randomUUID(), createdAt: Date.now() };
  const all = loadAll();
  all.push(event);
  saveAll(all);
  return event;
}

export function deleteEvent(id: string): void {
  saveAll(loadAll().filter((e) => e.id !== id));
}

export function todayStr(): string {
  return toDateStr(new Date());
}

export function toDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
