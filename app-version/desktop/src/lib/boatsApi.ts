/** Robot boats (agent-core /boats, per XMANDE user): ArduPilot/PX4 over MAVLink. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export interface Boat {
  id: string;
  name: string;
  /** COM5, udpin:0.0.0.0:14550, tcp:host:5760. */
  address: string;
  baud_rate: number;
  max_move_m: number;
  max_range_m: number;
  min_battery: number;
}

export interface BoatStatus {
  battery: number | null;
  lat: number | null;
  lon: number | null;
  speed_ms: number | null;
  heading: number | null;
  armed: boolean | null;
  mode: string | null;
  text: string;
}

export type BoatAction = "start" | "forward" | "back" | "left" | "right" | "goto" | "keep_position" | "return_home" | "stop" | "disarm";

const post = async <T>(path: string, body?: unknown): Promise<T> =>
  parseJsonOrThrow<T>(
    await agentFetch(`${AGENT_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

export async function listBoats(): Promise<Boat[]> {
  return parseJsonOrThrow<Boat[]>(await agentFetch(`${AGENT_BASE}/boats`));
}

export const saveBoat = (boat: Partial<Boat> & { name: string; address: string }) => post<Boat>("/boats", boat);

export async function deleteBoat(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/boats/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function boatStatus(id: string): Promise<BoatStatus> {
  return parseJsonOrThrow<BoatStatus>(await agentFetch(`${AGENT_BASE}/boats/${encodeURIComponent(id)}/status`));
}

/** The user's own click. Stop is never refused for being busy. */
export const boatCommand = async (id: string, action: BoatAction, extra: { amount?: number; lat?: number; lon?: number } = {}) =>
  (await post<{ result: string }>(`/boats/${encodeURIComponent(id)}/command`, { action, ...extra })).result;

export const stopAllBoats = async () => (await post<{ results: string[] }>("/boats/stop-all")).results;
