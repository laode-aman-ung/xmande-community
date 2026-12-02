/** The Android actuator: phones plugged in by USB with USB debugging (agent-core, ADB). */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export interface AndroidPhone {
  serial: string;
  state: string; // "device" | "unauthorized" | "offline" …
  model?: string;
  android?: string;
  battery?: number | null;
  charging?: boolean;
  error?: string;
}

export async function androidPhones(): Promise<{ adb_installed: boolean; phones: AndroidPhone[] }> {
  return parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/devices/android`));
}

/** The user's own click. Reboot is confirmed in the popup before this is called. */
export async function androidAction(action: string, serial?: string, value?: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/devices/android/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, serial: serial ?? null, value: value ?? null }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

async function postResult(path: string, body: unknown): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

/** Wireless debugging, step 1: the pairing ip:port and 6-digit code the phone shows. */
export const androidWifiPair = (host: string, port: number, code: string) => postResult("/devices/android/wifi/pair", { host, port, code });
/** Step 2: the phone's wireless debugging ip:port. */
export const androidWifiConnect = (host: string, port: number) => postResult("/devices/android/wifi/connect", { host, port });
export const androidWifiDisconnect = (serial: string) => postResult("/devices/android/wifi/disconnect", { serial });
