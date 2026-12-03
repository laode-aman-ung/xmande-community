/** Connected cars through Home Assistant (agent-core /cars, per XMANDE user). */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export type CarRisk = "low" | "ask";

export interface Car {
  id: string;
  name: string;
  entities: string[];
  /** What it can do, and whether the Assistant must ask first. */
  actions: Record<string, CarRisk>;
}

export interface CarCandidate {
  prefix: string;
  name: string;
  entities: { entity_id: string; name: string }[];
}

export interface CarStatus {
  car: string;
  text: string;
  values: { entity_id: string; name: string; state: string; unit: string; location?: { latitude: number; longitude: number } }[];
  actions: string[];
}

export async function listCars(): Promise<Car[]> {
  return parseJsonOrThrow<Car[]>(await agentFetch(`${AGENT_BASE}/cars`));
}

export async function carCandidates(): Promise<CarCandidate[]> {
  return (await parseJsonOrThrow<{ cars: CarCandidate[] }>(await agentFetch(`${AGENT_BASE}/cars/candidates`))).cars;
}

export async function saveCar(name: string, entities: string[], id?: string): Promise<Car> {
  const res = await agentFetch(`${AGENT_BASE}/cars`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, entities, id }),
  });
  return parseJsonOrThrow<Car>(res);
}

export async function deleteCar(id: string): Promise<void> {
  await parseJsonOrThrow(await agentFetch(`${AGENT_BASE}/cars/${encodeURIComponent(id)}`, { method: "DELETE" }));
}

export async function carStatus(id: string): Promise<CarStatus> {
  return parseJsonOrThrow<CarStatus>(await agentFetch(`${AGENT_BASE}/cars/${encodeURIComponent(id)}/status`));
}

/** The user's own click. */
export async function carAction(id: string, action: string): Promise<string> {
  const res = await agentFetch(`${AGENT_BASE}/cars/${encodeURIComponent(id)}/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action }),
  });
  return (await parseJsonOrThrow<{ result: string }>(res)).result;
}

export const CAR_ACTION_LABELS: Record<string, string> = {
  lock: "🔒 Lock",
  unlock: "🔓 Unlock",
  climate_on: "❄ Climate on",
  climate_off: "Climate off",
  start_charging: "⚡ Start charging",
  stop_charging: "Stop charging",
  honk: "📯 Honk",
  flash: "💡 Flash",
  open_trunk: "Open trunk",
  open_frunk: "Open frunk",
  refresh: "↻ Refresh",
};
