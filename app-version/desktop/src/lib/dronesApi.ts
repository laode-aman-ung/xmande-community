/** Drones (agent-core /drones, per XMANDE user): Tello over its Wi-Fi, or ArduPilot/PX4 over MAVLink. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export type DroneKind = "tello" | "mavlink";

export interface Drone {
  id: string;
  name: string;
  kind: DroneKind;
  /** Tello: its IP. MAVLink: COM5, udpin:0.0.0.0:14550, tcp:host:5760. */
  address: string;
  baud_rate: number;
  max_alt_m: number;
  max_move_m: number;
  min_battery: number;
}

export interface DroneStatus {
  battery: number | null;
  altitude_m: number | null;
  armed?: boolean | null;
  mode?: string | null;
  satellites?: number | null;
  text: string;
}

export type FlyAction =
  | "takeoff"
  | "up"
  | "down"
  | "forward"
  | "back"
  | "left"
  | "right"
  | "turn_left"
  | "turn_right"
  | "return_home"
  | "land"
  | "hover";

const post = async <T>(path: string, body?: unknown): Promise<T> =>
  parseJsonOrThrow<T>(
    await agentFetch(`${AGENT_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

export async function listDrones(): Promise<Drone[]> {
  return parseJsonOrThrow<Drone[]>(await agentFetch(`${AGENT_BASE}/drones`));
}

export const saveDrone = (drone: Partial<Drone> & { name: string; kind: DroneKind }) => post<Drone>("/drones", drone);

export async function deleteDrone(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/drones/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function droneStatus(id: string): Promise<DroneStatus> {
  return parseJsonOrThrow<DroneStatus>(await agentFetch(`${AGENT_BASE}/drones/${encodeURIComponent(id)}/status`));
}

/** The user's own click. Land and hover are never refused for being busy. */
export const flyDrone = async (id: string, action: FlyAction, amount?: number) =>
  (await post<{ result: string }>(`/drones/${encodeURIComponent(id)}/fly`, { action, amount })).result;

export const landAllDrones = async () => (await post<{ results: string[] }>("/drones/land-all")).results;

/** Motors off at once: the drone falls. */
export const emergencyStopDrone = async (id: string) => (await post<{ result: string }>(`/drones/${encodeURIComponent(id)}/emergency`)).result;
