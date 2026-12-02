/** Local-only persistence for Clock alarms and the single active timer.
 *
 * Lives here (not inside ClockView) so both the Clock app and the Assistant's
 * set_alarm/set_timer tools can read/write the same state, and so a single
 * watcher mounted once at the App level can fire notifications regardless of
 * which tab is active.
 */

import { getUserItem, removeUserItem, setUserItem } from "./userStorage";

export interface Alarm {
  id: string;
  time: string;
  label: string;
  enabled: boolean;
}

export interface TimerState {
  deadline: number;
  durationMs: number;
  label: string;
  notified: boolean;
}

const ALARMS_KEY = "xone.clockAlarms";
const TIMER_KEY = "xone.clockTimer";

export function loadAlarms(): Alarm[] {
  const raw = getUserItem(ALARMS_KEY);
  if (!raw) return [];
  try {
    return JSON.parse(raw) as Alarm[];
  } catch {
    return [];
  }
}

export function saveAlarms(alarms: Alarm[]): void {
  setUserItem(ALARMS_KEY, JSON.stringify(alarms));
}

export function addAlarm(time: string, label = ""): Alarm {
  const alarm: Alarm = { id: crypto.randomUUID(), time, label, enabled: true };
  const next = [...loadAlarms(), alarm].sort((a, b) => a.time.localeCompare(b.time));
  saveAlarms(next);
  return alarm;
}

export function loadTimer(): TimerState | null {
  const raw = getUserItem(TIMER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as TimerState;
  } catch {
    return null;
  }
}

export function saveTimer(timer: TimerState | null): void {
  if (timer) setUserItem(TIMER_KEY, JSON.stringify(timer));
  else removeUserItem(TIMER_KEY);
}

export function startTimer(minutes: number, label = ""): TimerState {
  const durationMs = Math.max(1, minutes) * 60000;
  const timer: TimerState = { deadline: Date.now() + durationMs, durationMs, label, notified: false };
  saveTimer(timer);
  return timer;
}

function playBeep(): void {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
    osc.onended = () => void ctx.close();
  } catch {
    // Audio unavailable; notification alone still fires.
  }
}

export function notify(title: string, body: string): void {
  playBeep();
  if ("Notification" in window && Notification.permission === "granted") {
    new Notification(title, { body });
  }
}

const firedAlarmKeys = new Set<string>();

/** Call on an interval (mounted once, regardless of which tab is active) to fire
 * due alarms and the active timer's completion notification. */
export function tickClock(): void {
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const hhmm = now.toTimeString().slice(0, 5);
  for (const a of loadAlarms()) {
    if (!a.enabled || a.time !== hhmm) continue;
    const key = `${a.id}@${dateStr}@${hhmm}`;
    if (firedAlarmKeys.has(key)) continue;
    firedAlarmKeys.add(key);
    notify("Alarm", a.label || a.time);
  }

  const timer = loadTimer();
  if (timer && !timer.notified && Date.now() >= timer.deadline) {
    notify("Timer done", timer.label || `${Math.round(timer.durationMs / 60000)} minute timer finished`);
    saveTimer({ ...timer, notified: true });
  }
}
