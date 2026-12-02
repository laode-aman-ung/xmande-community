/**
 * Out-View: the only thing external screens show — the meeting-app window, the second display
 * or projector, Wireless Display (Miracast), and a Chromecast/TV. Viewers (Markdown, Notepad,
 * PDF, Spreadsheet) call these instead of window.xone directly, so each page change, scroll
 * and edit reaches every one of them: the Out-View window through Electron, and the TV through
 * agent-core. Supports 1 to 4 tabs simultaneously in Split or Grid Out-View.
 */
import { useCallback, useEffect, useId, useRef } from "react";
import { syncOutView, startCast, stopCast } from "./castApi";

export type ShareTarget = "window" | "display2" | "cast" | "miracast" | "browser";
export type OutViewLayout = "auto" | "split-h" | "split-v" | "grid";

export const MAX_OUTVIEW_SLOTS = 4;

export interface OutViewSlot {
  slotId: string;
  title: string;
  html: string;
}

let casting = false;
let scrollTimer: ReturnType<typeof setTimeout> | null = null;
let htmlTimer: ReturnType<typeof setTimeout> | null = null;
let pendingScroll: { rx: number; ry: number } | null = null;
let pendingHtml: string | null = null;

interface ActiveTargetEntry {
  key: string;
  target: ShareTarget;
  device?: string;
  deviceId?: string;
  /** Open in Browser only: the link, once the server hands it back. */
  url?: string;
}

const sources = new Map<string, () => { title: string; html: string }>();
let outViewSlots: OutViewSlot[] = [];
let outViewLayout: OutViewLayout = "auto";
let activeTargets: ActiveTargetEntry[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) fn();
}

export function subscribeOutViewSlots(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function registerOutViewSource(
  slotId: string,
  getOutView: () => { title: string; html: string },
): () => void {
  sources.set(slotId, getOutView);
  return () => {
    sources.delete(slotId);
    const before = outViewSlots.length;
    outViewSlots = outViewSlots.filter((s) => s.slotId !== slotId);
    if (outViewSlots.length !== before) notify();
  };
}

export function getOutViewSlots(): OutViewSlot[] {
  return outViewSlots;
}

export function getOutViewLayout(): OutViewLayout {
  return outViewLayout;
}

export function setOutViewLayout(layout: OutViewLayout): void {
  outViewLayout = layout;
  notify();
}

export function addOutViewSlot(slotId: string): boolean {
  const getter = sources.get(slotId);
  if (!getter) return false;
  const { title, html } = getter();
  const idx = outViewSlots.findIndex((s) => s.slotId === slotId);
  if (idx >= 0) {
    outViewSlots = outViewSlots.map((s, i) => (i === idx ? { slotId, title, html } : s));
    notify();
    return true;
  }
  if (outViewSlots.length >= MAX_OUTVIEW_SLOTS) return false;
  outViewSlots = [...outViewSlots, { slotId, title, html }];
  notify();
  return true;
}

export function removeOutViewSlot(slotId: string): void {
  const next = outViewSlots.filter((s) => s.slotId !== slotId);
  if (next.length === outViewSlots.length) return;
  outViewSlots = next;
  notify();
}

export function clearOutViewSlots(): void {
  if (outViewSlots.length === 0) return;
  outViewSlots = [];
  notify();
}

function refreshSlotContents(): OutViewSlot[] {
  outViewSlots = outViewSlots.map((slot) => {
    const getter = sources.get(slot.slotId);
    if (!getter) return slot;
    const { title, html } = getter();
    return { slotId: slot.slotId, title, html };
  });
  return outViewSlots;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeAttr(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function resolveGridTemplate(count: number, layout: OutViewLayout): { cols: string; rows: string } {
  if (count <= 1) return { cols: "1fr", rows: "1fr" };
  if (layout === "split-h") return { cols: `repeat(${count}, minmax(0, 1fr))`, rows: "1fr" };
  if (layout === "split-v") return { cols: "1fr", rows: `repeat(${count}, minmax(0, 1fr))` };
  if (layout === "grid" || count >= 3) {
    return { cols: "1fr 1fr", rows: count > 2 ? "1fr 1fr" : "1fr" };
  }
  return { cols: "1fr 1fr", rows: "1fr" };
}

export function buildCompositeOutViewHtml(
  slots: OutViewSlot[],
  layout: OutViewLayout = outViewLayout,
): { title: string; html: string } {
  if (slots.length === 0) return { title: "Out-View", html: "" };
  if (slots.length === 1) return { title: slots[0].title, html: slots[0].html };

  const { cols, rows } = resolveGridTemplate(slots.length, layout);
  const title = slots.map((s) => s.title).join(" · ");
  const panes = slots
    .map(
      (s) => `<section class="xone-slot" data-slot="${escapeAttr(s.slotId)}">
        <iframe sandbox="allow-scripts" data-slot-frame="${escapeAttr(s.slotId)}" srcdoc="${escapeAttr(s.html)}"></iframe>
      </section>`,
    )
    .join("\n");

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #14161c;
    color: #f5f5f7;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  }
  .xone-grid {
    display: grid;
    grid-template-columns: ${cols};
    grid-template-rows: ${rows};
    gap: 6px;
    padding: 6px;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
  }
  .xone-slot {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: #1e1e1e;
  }
  iframe {
    flex: 1;
    width: 100%;
    height: 100%;
    border: none;
    background: #14161c;
  }
</style>
</head>
<body>
  <div class="xone-grid">${panes}</div>
  <script>
    function __findFrame(slotId) {
      var frames = document.querySelectorAll("iframe[data-slot-frame]");
      for (var i = 0; i < frames.length; i++) {
        if (frames[i].getAttribute("data-slot-frame") === slotId) return frames[i];
      }
      return null;
    }
    window.__xoneSetSlotPage = function(slotId, idx) {
      var f = __findFrame(slotId);
      if (f && f.contentWindow) {
        f.contentWindow.postMessage({ type: "xone-page", index: idx }, "*");
      }
    };
    window.__xoneSetSlotScroll = function(slotId, rx, ry) {
      var f = __findFrame(slotId);
      if (f && f.contentWindow) {
        f.contentWindow.postMessage({ type: "xone-scroll", rx: rx, ry: ry }, "*");
      }
    };
    window.__xoneSetSlotHtml = function(slotId, html) {
      var f = __findFrame(slotId);
      if (f && f.contentWindow) {
        f.contentWindow.postMessage({ type: "xone-html", html: html }, "*");
      }
    };
  </script>
</body>
</html>`;
  return { title, html };
}

function toTv(body: { page?: number; rx?: number; ry?: number; html?: string; slot_id?: string }): void {
  if (!casting) return;
  syncOutView(body)
    .then((r) => {
      if (!r.casting) casting = false; // stopped elsewhere (the TV remote, the Assistant)
    })
    .catch(() => undefined);
}

function isMultiModeFor(slotId?: string): boolean {
  if (outViewSlots.length < 2) return false;
  if (!slotId) return false;
  return outViewSlots.some((s) => s.slotId === slotId);
}

// Per-slot debounce state (Multi-Tab Out-View): keyed by slotId, so one tab's typing/scrolling
// doesn't stall another's, and each patches only its own pane on the TV instead of resending
// the whole composite page (which previously starved out tabs with heavy content, e.g. PDF).
const slotScrollTimers = new Map<string, ReturnType<typeof setTimeout>>();
const slotHtmlTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingSlotScroll = new Map<string, { rx: number; ry: number }>();
const pendingSlotHtml = new Map<string, string>();

export function syncSharePage(index: number, slotId?: string): void {
  const multi = isMultiModeFor(slotId);
  void window.xone.syncSharePage(index, multi ? slotId : undefined);
  if (multi) toTv({ page: index, slot_id: slotId });
  else toTv({ page: index });
}

export function syncShareScroll(rx: number, ry: number, slotId?: string): void {
  const multi = isMultiModeFor(slotId);
  void window.xone.syncShareScroll(rx, ry, multi ? slotId : undefined);
  if (!casting) return;
  if (multi && slotId) {
    pendingSlotScroll.set(slotId, { rx, ry });
    if (slotScrollTimers.has(slotId)) return;
    slotScrollTimers.set(
      slotId,
      setTimeout(() => {
        slotScrollTimers.delete(slotId);
        const p = pendingSlotScroll.get(slotId);
        pendingSlotScroll.delete(slotId);
        if (p) toTv({ ...p, slot_id: slotId });
      }, 150),
    );
    return;
  }
  pendingScroll = { rx, ry };
  if (scrollTimer) return;
  scrollTimer = setTimeout(() => {
    scrollTimer = null;
    if (pendingScroll) toTv(pendingScroll);
    pendingScroll = null;
  }, 150);
}

export function syncShareHtml(html: string, slotId?: string): void {
  const multi = isMultiModeFor(slotId);
  void window.xone.syncShareHtml(html, multi ? slotId : undefined);
  if (!casting) return;
  if (multi && slotId) {
    pendingSlotHtml.set(slotId, html);
    if (slotHtmlTimers.has(slotId)) return;
    slotHtmlTimers.set(
      slotId,
      setTimeout(() => {
        slotHtmlTimers.delete(slotId);
        const h = pendingSlotHtml.get(slotId);
        pendingSlotHtml.delete(slotId);
        if (h !== undefined) toTv({ html: h, slot_id: slotId });
      }, 400),
    );
    return;
  }
  pendingHtml = html;
  if (htmlTimer) clearTimeout(htmlTimer);
  htmlTimer = setTimeout(() => {
    htmlTimer = null;
    if (pendingHtml !== null) toTv({ html: pendingHtml });
    pendingHtml = null;
  }, 400);
}

/**
 * One Multi-Tab Out-View slot for this viewer instance (Notepad, PDF, Markdown, Spreadsheet…).
 *
 * `getOutView` is registered here — tied to the viewer's own lifetime, via `slotId` which
 * `useId()` keeps stable across that viewer's re-renders — rather than inside ShareViewMenu.
 * ShareViewMenu's own JSX can legitimately unmount and remount as a viewer toggles Full View or
 * similar (it often lives in a conditional branch of the viewer's render), and doing the
 * registration there meant that flicker silently dropped the tab out of `outViewSlots`: sharing
 * from a PDF tab, say, would hide its own Share View button in Full View, unregistering it and
 * breaking the Multi-Tab Out-View for every tab, not just that one.
 */
export function useShareSlot(getOutView: () => { title: string; html: string }) {
  const slotId = useId();
  const getOutViewRef = useRef(getOutView);
  getOutViewRef.current = getOutView;
  useEffect(() => registerOutViewSource(slotId, () => getOutViewRef.current()), [slotId]);
  const syncHtml = useCallback((html: string) => syncShareHtml(html, slotId), [slotId]);
  const syncScroll = useCallback((rx: number, ry: number) => syncShareScroll(rx, ry, slotId), [slotId]);
  const syncPage = useCallback((index: number) => syncSharePage(index, slotId), [slotId]);
  return { slotId, syncHtml, syncScroll, syncPage };
}

function targetKey(target: ShareTarget, device?: string, deviceId?: string): string {
  if (target === "window") return "window";
  if (target === "display2") return "display2";
  if (target === "browser") return "browser";
  if (target === "miracast") return `miracast:${deviceId ?? "default"}`;
  return `cast:${(device ?? "default").trim().toLowerCase()}`;
}

function recordActiveTarget(target: ShareTarget, device?: string, deviceId?: string, url?: string): void {
  const key = targetKey(target, device, deviceId);
  const entry: ActiveTargetEntry = { key, target, device, deviceId, url };
  const idx = activeTargets.findIndex((t) => t.key === key);
  if (idx >= 0) {
    activeTargets = activeTargets.map((t, i) => (i === idx ? entry : t));
  } else {
    activeTargets = [...activeTargets, entry];
  }
  notify();
}

/** Open in Browser only: the link for the active session, if there is one. */
export function getBrowserShareUrl(): string | undefined {
  return activeTargets.find((t) => t.target === "browser")?.url;
}

/** Is the Out-View window / External Display #2 currently open? For the Stop button in the menu. */
export function isOutViewWindowActive(target: "window" | "display2"): boolean {
  return activeTargets.some((t) => t.target === target);
}

/** Stop sharing to the Out-View window or External Display #2 — the Stop button in the menu. */
export async function stopOutViewWindow(target: "window" | "display2"): Promise<void> {
  await window.xone.closeShareWindow(target);
  outViewWindowStopped(target);
}

async function sendToTarget(
  target: ShareTarget,
  title: string,
  html: string,
  device?: string,
  deviceId?: string,
): Promise<string> {
  if (target === "browser") {
    const existingUrl = getBrowserShareUrl();
    if (existingUrl) {
      // Reuse the same link for an already-open browser tab: starting a new session would mint
      // a new token/URL that tab has no way of following, so push the new structure through
      // `page_html` instead — its polling rebuilds the page in place when that changes.
      await syncOutView({ page_html: html });
      recordActiveTarget(target, device, deviceId, existingUrl);
      return `Out-View "${title}" updated at ${existingUrl}`;
    }
    const st = await startCast({ outview_html: html, title, keep_existing: true, browser: true });
    casting = true;
    recordActiveTarget(target, device, deviceId, st.url);
    return st.url ? `Out-View "${title}" is open at ${st.url}` : `Out-View "${title}" is open in any browser.`;
  }
  recordActiveTarget(target, device, deviceId);
  if (target === "cast") {
    const st = await startCast({ device, outview_html: html, title, keep_existing: true });
    casting = true;
    return `Out-View "${title}" is on ${st.device?.name ?? "the TV"}.`;
  }
  if (target === "miracast") {
    if (!deviceId) throw new Error("No Wireless Display selected.");
    const st = await window.xone.miracastStart({
      deviceId,
      deviceName: device ?? "Wireless Display",
      title,
      html,
    });
    return `Out-View "${st.title}" is streaming to ${st.deviceName}.`;
  }
  const res = await window.xone.openShareWindow(title, html, target);
  if (target === "display2" && !res.onDisplay2) {
    return `Out-View "${res.windowTitle}" is open (no second display found).`;
  }
  return target === "display2"
    ? `Out-View "${res.windowTitle}" is full screen on External Display.`
    : `Out-View "${res.windowTitle}" is ready for screen sharing.`;
}

/**
 * Show the Out-View on a target. Returns a line for the viewer's status bar.
 *
 * Whether this builds a Multi-Tab composite is decided from the live `outViewSlots` registry,
 * never from the calling tab's own React state (`slots.length` in ShareViewMenu) — that state can
 * be a render behind the global registry, and trusting it here used to let whichever tab's local
 * copy was stale silently collapse `outViewSlots` down to just itself, wiping every other tab out
 * of the Multi-Tab Out-View the moment that (now single) tab shared.
 */
export async function openOutView(
  target: ShareTarget,
  title: string,
  html: string,
  device?: string,
  deviceId?: string,
  opts?: { slotId?: string },
): Promise<string> {
  if (outViewSlots.length >= 2) {
    const refreshed = refreshSlotContents();
    const composite = buildCompositeOutViewHtml(refreshed, outViewLayout);
    return sendToTarget(target, composite.title, composite.html, device, deviceId);
  }
  if (opts?.slotId && outViewSlots.length === 0) {
    outViewSlots = [{ slotId: opts.slotId, title, html }];
    notify();
  }
  return sendToTarget(target, title, html, device, deviceId);
}

/** Re-push the current multi-tab Out-View to all active targets (HDMI, Miracast, all Chromecasts). */
export async function refreshActiveOutView(): Promise<string | null> {
  if (activeTargets.length === 0 || outViewSlots.length === 0) return null;
  const refreshed = refreshSlotContents();
  const composite = buildCompositeOutViewHtml(refreshed, outViewLayout);
  const results = await Promise.allSettled(
    activeTargets.map((t) => sendToTarget(t.target, composite.title, composite.html, t.device, t.deviceId)),
  );
  const firstOk = results.find((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled");
  return firstOk ? firstOk.value : null;
}

/**
 * Once nothing is showing the Out-View any more, drop its Multi-Tab registry and layout —
 * otherwise the next session silently inherits the slots/layout of a session the user already
 * closed, and can jump straight to a Multi-Tab composite nobody asked for this time.
 */
function resetOutViewSessionIfNoTargets(): void {
  if (activeTargets.length > 0) return;
  outViewSlots = [];
  outViewLayout = "auto";
  for (const t of slotScrollTimers.values()) clearTimeout(t);
  for (const t of slotHtmlTimers.values()) clearTimeout(t);
  slotScrollTimers.clear();
  slotHtmlTimers.clear();
  pendingSlotScroll.clear();
  pendingSlotHtml.clear();
  if (scrollTimer) {
    clearTimeout(scrollTimer);
    scrollTimer = null;
  }
  if (htmlTimer) {
    clearTimeout(htmlTimer);
    htmlTimer = null;
  }
  pendingScroll = null;
  pendingHtml = null;
  notify();
}

export function outViewCastStopped(deviceName?: string): void {
  if (deviceName) {
    const key = targetKey("cast", deviceName);
    activeTargets = activeTargets.filter((t) => t.key !== key);
  } else {
    activeTargets = activeTargets.filter((t) => t.target !== "cast");
  }
  casting = activeTargets.some((t) => t.target === "cast" || t.target === "browser");
  resetOutViewSessionIfNoTargets();
}

export function outViewMiracastStopped(): void {
  activeTargets = activeTargets.filter((t) => t.target !== "miracast");
  resetOutViewSessionIfNoTargets();
}

/** Stop the Open in Browser link — the Stop button in the menu. */
export async function stopBrowserShare(): Promise<void> {
  await stopCast("Browser");
  outViewBrowserStopped();
}

export function outViewBrowserStopped(): void {
  activeTargets = activeTargets.filter((t) => t.target !== "browser");
  casting = activeTargets.some((t) => t.target === "cast" || t.target === "browser");
  resetOutViewSessionIfNoTargets();
}

/** The Out-View window (or Display #2) was closed — by its own ✕ or window.xone.closeShareWindow(). */
export function outViewWindowStopped(target: "window" | "display2"): void {
  activeTargets = activeTargets.filter((t) => t.target !== target);
  resetOutViewSessionIfNoTargets();
}

window.xone.onShareWindowClosed(outViewWindowStopped);

// --- Shares asked for elsewhere (the Assistant's cast_to_tv) ---

export const SHARE_REQUEST_EVENT = "xone:share-request";
const pending = new Map<string, { target: ShareTarget; device?: string; at: number }>();

const norm = (p: string) => p.replace(/[\\/]+/g, "/").toLowerCase();

/** Ask the viewer showing `path` to start its Share View on a target once it's loaded. */
export function requestShare(path: string, target: ShareTarget, device?: string): void {
  pending.set(norm(path), { target, device, at: Date.now() });
  window.dispatchEvent(new CustomEvent(SHARE_REQUEST_EVENT));
}

/** The request for this file, if there's a fresh one (at most a minute old); taken once. */
export function takeShareRequest(path: string | null | undefined): { target: ShareTarget; device?: string } | null {
  if (!path) return null;
  const key = norm(path);
  const req = pending.get(key);
  if (!req) return null;
  pending.delete(key);
  return Date.now() - req.at < 60_000 ? req : null;
}
