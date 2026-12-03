/** Cast to TV (agent-core /cast, per XMANDE user): Chromecast, Google TV, TVs with Chromecast built-in. */
import { AGENT_BASE, agentFetch, parseJsonOrThrow } from "./api";

export interface CastDevice {
  uuid: string;
  name: string;
  model: string;
  host: string;
  port?: number;
}

export interface CastStatus {
  active: boolean;
  device?: CastDevice;
  kind?: "outview" | "slides" | "video" | "url" | "youtube";
  title?: string;
  elapsed_s?: number;
  target_minutes?: number | null;
  slide?: number;
  slides?: number;
  notes?: string;
  next_preview?: string;
  auto_seconds?: number | null;
  rendered_with?: string;
  paused?: boolean;
  stopped?: boolean;
  sessions?: CastStatus[];
  /** Open in Browser only: the link, for any browser on the LAN — no device needed. */
  url?: string;
}

const post = async <T>(path: string, body?: unknown): Promise<T> =>
  parseJsonOrThrow<T>(
    await agentFetch(`${AGENT_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

export async function listCastDevices(refresh = false): Promise<CastDevice[]> {
  return parseJsonOrThrow<CastDevice[]>(await agentFetch(`${AGENT_BASE}/cast/devices${refresh ? "?refresh=true" : ""}`));
}

export async function castStatus(): Promise<CastStatus> {
  return parseJsonOrThrow<CastStatus>(await agentFetch(`${AGENT_BASE}/cast`));
}

export const startCast = (req: {
  device?: string;
  path?: string;
  url?: string;
  outview_html?: string;
  title?: string;
  target_minutes?: number;
  auto_seconds?: number;
  keep_existing?: boolean;
  /** Open in Browser: serve the Out-View as a plain link, no Chromecast/TV needed. */
  browser?: boolean;
}) => post<CastStatus>("/cast", req);

export const castControl = (action: string, value?: number) => post<CastStatus>("/cast/control", { action, value });

/**
 * Mirror the viewer to the TV while its Out-View is cast. With `slot_id` (Multi-Tab Out-View),
 * only that tab's pane is patched on the TV instead of resending the whole composite page.
 * `page_html` is different: the Out-View's own structure changed (a tab added/removed, or the
 * layout changed) — an Open in Browser tab can't be told to reload a new link, so this rebuilds
 * it in place, kept apart from `html`/`slot_id` so an ordinary content patch never triggers it.
 * casting=false: nothing is cast any more.
 */
export const syncOutView = (body: { page?: number; rx?: number; ry?: number; html?: string; slot_id?: string; page_html?: string }) =>
  post<{ casting: boolean }>("/cast/outview/sync", body);

export const stopCast = async (device?: string) => (await post<{ result: string }>("/cast/stop", device ? { device } : undefined)).result;

export const CASTABLE = /\.(md|markdown|pdf|pptx|mp4|m4v|webm|mkv|mov|mp3|m4a)$/i;

/** "4:05" */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** An API error as a sentence: '502: {"detail":"Couldn't cast…"}' -> "Couldn't cast…". */
export function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const m = text.match(/^\d{3}:\s*(\{[\s\S]*\})\s*$/);
  if (m) {
    try {
      const detail = (JSON.parse(m[1]) as { detail?: unknown }).detail;
      if (typeof detail === "string") return detail;
    } catch {
      // not JSON after all
    }
  }
  return text;
}

