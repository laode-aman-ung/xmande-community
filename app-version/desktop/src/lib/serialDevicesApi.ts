/** Serial (USB COM port) ports and saved serial devices (agent-core, per XMANDE user). */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";
import type { MqttRisk } from "./mqttDevicesApi";

export const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 250000, 500000, 921600, 1000000];

export interface SerialPort {
  port: string;
  description: string;
}

export interface SerialDevice {
  id: string;
  name: string;
  port: string;
  baud_rate: number;
  commands: Record<string, string>;
  risk: MqttRisk;
  newline: boolean;
}

export async function listSerialPorts(): Promise<SerialPort[]> {
  return (await parseJsonOrThrow<{ ports: SerialPort[] }>(await agentFetch(`${AGENT_BASE}/devices/serial`))).ports;
}

export async function listSerialDevices(): Promise<SerialDevice[]> {
  return parseJsonOrThrow<SerialDevice[]>(await agentFetch(`${AGENT_BASE}/devices/serial/devices`));
}

export async function saveSerialDevice(device: Omit<SerialDevice, "id"> & { id?: string }): Promise<SerialDevice> {
  const res = await agentFetch(`${AGENT_BASE}/devices/serial/devices`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(device),
  });
  return parseJsonOrThrow<SerialDevice>(res);
}

export async function deleteSerialDevice(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/devices/serial/devices/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

/** The user's own click: sent directly, whatever the device's risk. */
export async function sendSerialDeviceCommand(id: string, command: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/devices/serial/devices/${encodeURIComponent(id)}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}
