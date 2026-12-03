/** Bluetooth LE devices (agent-core, per XMANDE user): nearby scan and saved devices. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";
import type { MqttRisk } from "./mqttDevicesApi";

export interface BleNearby {
  address: string;
  name: string;
  rssi: number | null;
}

/** A sensor value to read: where it lives and how its bytes become a number. */
export interface BleReading {
  name: string;
  characteristic: string;
  format: string; // uint8, int16le, uint16le, float32le, utf8, hex, …
  scale: number;
  unit: string;
  notify: boolean;
}

export interface BleReadResult {
  name: string;
  unit: string;
  value?: number | string;
  error?: string;
}

export interface BleDevice {
  id: string;
  name: string;
  address: string;
  characteristic: string;
  commands: Record<string, string>;
  risk: MqttRisk;
  with_response: boolean;
  readings: BleReading[];
}

export async function scanBle(): Promise<BleNearby[]> {
  return (await parseJsonOrThrow<{ devices: BleNearby[] }>(await agentFetch(`${AGENT_BASE}/devices/ble/scan`))).devices;
}

export async function listBleDevices(): Promise<BleDevice[]> {
  return parseJsonOrThrow<BleDevice[]>(await agentFetch(`${AGENT_BASE}/devices/ble/devices`));
}

export async function saveBleDevice(device: Omit<BleDevice, "id"> & { id?: string }): Promise<BleDevice> {
  const res = await agentFetch(`${AGENT_BASE}/devices/ble/devices`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(device),
  });
  return parseJsonOrThrow<BleDevice>(res);
}

export async function deleteBleDevice(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/devices/ble/devices/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

/** The user's own click: sent directly, whatever the device's risk. */
export async function sendBleDeviceCommand(id: string, command: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/devices/ble/devices/${encodeURIComponent(id)}/send`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

/** Read a device's sensor values (the user's own click). */
export async function readBleSensors(id: string): Promise<{ text: string; readings: BleReadResult[] }> {
  return parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/devices/ble/devices/${encodeURIComponent(id)}/read`));
}

/** "temperature=2a6e int16le x0.01 °C notify" (one per line or comma) <-> readings. */
export function parseReadings(text: string): BleReading[] {
  const out: BleReading[] = [];
  for (const part of text.split(/[\n,]/)) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const words = part.slice(eq + 1).trim().split(/\s+/).filter(Boolean);
    if (!name || words.length === 0) continue;
    const reading: BleReading = { name, characteristic: words[0], format: "uint8", scale: 1, unit: "", notify: false };
    for (const w of words.slice(1)) {
      if (w.toLowerCase() === "notify") reading.notify = true;
      else if (/^x-?[\d.]+$/i.test(w)) reading.scale = Number(w.slice(1));
      else if (/^(u?int(8|16|32)(le|be)?|float32le|utf8|hex)$/i.test(w)) reading.format = w.toLowerCase();
      else reading.unit = reading.unit ? `${reading.unit} ${w}` : w;
    }
    out.push(reading);
  }
  return out;
}

export function formatReadings(readings: BleReading[]): string {
  return readings
    .map((r) => [`${r.name}=${r.characteristic}`, r.format, r.scale !== 1 ? `x${r.scale}` : "", r.unit, r.notify ? "notify" : ""].filter(Boolean).join(" "))
    .join(", ");
}

/** Standard Bluetooth SIG characteristics most sensors use. */
export const READING_PRESETS: { label: string; text: string }[] = [
  { label: "Battery", text: "battery=2a19 uint8 %" },
  { label: "Temperature", text: "temperature=2a6e int16le x0.01 °C" },
  { label: "Humidity", text: "humidity=2a6f uint16le x0.01 %" },
];

export interface BluetoothDeviceInfo {
  id: string;
  name: string;
  address: string;
  protocol: "classic" | "ble";
  paired: boolean;
  connected: boolean;
  category: "audio" | "phone" | "tv" | "computer" | "other";
}

export interface AudioOutputInfo {
  id: string;
  name: string;
  is_default: boolean;
  is_bluetooth: boolean;
}

export async function scanBluetoothDevices(): Promise<BluetoothDeviceInfo[]> {
  return (await parseJsonOrThrow<{ devices: BluetoothDeviceInfo[] }>(await agentFetch(`${AGENT_BASE}/devices/bluetooth/scan`))).devices;
}

export async function pairBluetoothDevice(id: string): Promise<{ name: string; paired: boolean; status: string }> {
  const res = await agentFetch(`${AGENT_BASE}/devices/bluetooth/pair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return parseJsonOrThrow(res);
}

export async function unpairBluetoothDevice(id: string): Promise<{ name: string; status: string }> {
  const res = await agentFetch(`${AGENT_BASE}/devices/bluetooth/unpair`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return parseJsonOrThrow(res);
}

export async function listAudioOutputs(): Promise<AudioOutputInfo[]> {
  return (await parseJsonOrThrow<{ outputs: AudioOutputInfo[] }>(await agentFetch(`${AGENT_BASE}/devices/bluetooth/audio`))).outputs;
}

export async function setDefaultAudioOutput(target: string): Promise<{ name: string; id: string }> {
  const res = await agentFetch(`${AGENT_BASE}/devices/bluetooth/audio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target }),
  });
  return parseJsonOrThrow(res);
}

export async function sendBluetoothFile(path: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/devices/bluetooth/send-file`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ path }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

export async function receiveBluetoothFile(): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/devices/bluetooth/receive-file`, { method: "POST" });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}
