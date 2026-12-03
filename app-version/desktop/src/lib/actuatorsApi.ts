/** The "This PC" actuator and the actuator activity log (agent-core, per XMANDE user). */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export interface PcStatus {
  volume: number | null;
  muted: boolean | null;
  battery?: number | null;
  plugged_in?: boolean;
}

export interface PcInfo {
  available: boolean;
  error?: string;
  status?: PcStatus;
  actions?: { name: string; risk: "low" | "power"; description: string }[];
}

export interface ActuatorLogEntry {
  at: number;
  actuator: string;
  action: string;
  value: unknown;
  source: "assistant" | "user";
  ok: boolean;
  result: string;
}

export async function pcInfo(): Promise<PcInfo> {
  return parseJsonOrThrow<PcInfo>(await agentFetch(`${AGENT_BASE}/actuators/pc`));
}

export async function pcAction(action: string, value?: number): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/actuators/pc`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, value: value ?? null }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

export async function actuatorLog(limit = 5): Promise<ActuatorLogEntry[]> {
  return parseJsonOrThrow<ActuatorLogEntry[]>(await agentFetch(`${AGENT_BASE}/actuators/log?limit=${limit}`));
}
