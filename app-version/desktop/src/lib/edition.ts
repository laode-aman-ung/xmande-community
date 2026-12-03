/** Build-time edition flag separating XMANDE Community (Open Source / BYOK) and XMANDE Pro (Subscription). */

export type XoneEdition = "community" | "pro";

export const XONE_EDITION: XoneEdition =
  import.meta.env.VITE_XONE_EDITION === "community" ? "community" : "pro";

export const IS_PRO_EDITION = XONE_EDITION === "pro";

/** Server-hosted social & WebRTC communication tabs exclusive to XMANDE Pro. */
export const PRO_ONLY_TABS = new Set<string>(["chat", "contacts", "calls", "meeting"]);
