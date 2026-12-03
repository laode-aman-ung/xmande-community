/** Saved MQTT devices (agent-core, per XMANDE user): named commands with a risk level. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export type MqttRisk = "low" | "ask";

export interface MqttDevice {
  id: string;
  name: string;
  topic: string;
  commands: Record<string, string>;
  risk: MqttRisk;
  retain: boolean;
}

export async function listMqttDevices(): Promise<MqttDevice[]> {
  return parseJsonOrThrow<MqttDevice[]>(await agentFetch(`${AGENT_BASE}/smarthome/mqtt/devices`));
}

export async function saveMqttDevice(device: Omit<MqttDevice, "id"> & { id?: string }): Promise<MqttDevice> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/mqtt/devices`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(device),
  });
  return parseJsonOrThrow<MqttDevice>(res);
}

export async function deleteMqttDevice(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/smarthome/mqtt/devices/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

/** The user's own click: sent directly, whatever the device's risk. */
export async function sendMqttDeviceCommand(id: string, command: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/smarthome/mqtt/devices/${encodeURIComponent(id)}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

/** "on=ON, off=OFF" (or one per line) <-> {on: "ON", off: "OFF"} */
export function parseCommands(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(/[\n,]/)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (key) out[key] = part.slice(eq + 1).trim();
  }
  return out;
}

export function formatCommands(commands: Record<string, string>): string {
  return Object.entries(commands)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
}
