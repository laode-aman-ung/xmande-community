import { AGENT_BASE } from "./api";

/** A local file served by agent-core — works for <img>/<video> in dev and installed builds alike.
 * Those tags can't send headers, so the access token rides in the query string (agent-core
 * accepts that for this read-only endpoint only). */
export function localFileSrc(p: string): string {
  return `${AGENT_BASE}/fs/file?path=${encodeURIComponent(p)}&token=${encodeURIComponent(window.xone.agentToken)}`;
}
