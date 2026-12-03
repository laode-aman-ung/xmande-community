/** Welcome window preferences and "first time today" tracking, per signed-in user. */
import { getUserItem, setUserItem } from "../lib/userStorage";

const ENABLED_KEY = "xone.welcomeEnabled";
const VOICE_KEY = "xone.welcomeVoice";
const VOLUME_KEY = "xone.welcomeVolume";
const NAME_KEY = "xone.welcomeName";

/** The welcome voice never goes above half of the device's volume. */
export const MAX_WELCOME_VOLUME = 0.5;

export function todayStr(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function dayKey(userId: number): string {
  return `xone.welcomeDay.u${userId}`;
}

/** True the first time XMANDE is opened today by this user. */
export function firstWelcomeToday(userId: number): boolean {
  return localStorage.getItem(dayKey(userId)) !== todayStr();
}

export function markWelcomedToday(userId: number): void {
  localStorage.setItem(dayKey(userId), todayStr());
}

export const welcomeEnabled = () => getUserItem(ENABLED_KEY) !== "0";
export const setWelcomeEnabled = (on: boolean) => setUserItem(ENABLED_KEY, on ? "1" : "0");

export const welcomeVoiceOn = () => getUserItem(VOICE_KEY) !== "0";
export const setWelcomeVoiceOn = (on: boolean) => setUserItem(VOICE_KEY, on ? "1" : "0");

/** 0.1-0.5 of the device volume (default 0.5). */
export function welcomeVolume(): number {
  const v = Number(getUserItem(VOLUME_KEY));
  return Number.isFinite(v) && v > 0 ? Math.min(MAX_WELCOME_VOLUME, Math.max(0.1, v)) : MAX_WELCOME_VOLUME;
}
export const setWelcomeVolume = (v: number) => setUserItem(VOLUME_KEY, String(Math.min(MAX_WELCOME_VOLUME, Math.max(0.1, v))));

export const rememberedName = () => getUserItem(NAME_KEY) ?? "";
export const rememberName = (name: string) => name && setUserItem(NAME_KEY, name);
