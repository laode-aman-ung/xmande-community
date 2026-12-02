/**
 * External Chrome CDP Window Docking using playwright-core + launchPersistentContext.
 *
 * Launches real Google Chrome (`channel: "chrome"`) with `--app=<url>` and
 * `--disable-blink-features=AutomationControlled` (and `--enable-automation` removed)
 * so Google sign-in works without automation blocks, and docks/syncs the external Chrome
 * window position & size in real time via CDP `Browser.setWindowBounds` following the
 * renderer's `#browser-canvas` ResizeObserver and Electron BrowserWindow `move`/`resize`.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { type BrowserContext, type CDPSession, type Page, chromium } from "playwright-core";

export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DockSession {
  userId: number;
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  windowId: number;
  visible: boolean;
}

const sessions = new Map<number, DockSession>();
const attachedWindows = new WeakSet<BrowserWindow>();
let lastRect: CanvasRect | null = null;
let lastMainWindow: BrowserWindow | null = null;

function computeScreenBounds(win: BrowserWindow, rect: CanvasRect) {
  const content = win.getContentBounds();
  return {
    left: Math.round(content.x + rect.x),
    top: Math.round(content.y + rect.y),
    width: Math.max(200, Math.round(rect.width)),
    height: Math.max(150, Math.round(rect.height)),
  };
}

async function applyBounds(session: DockSession, win: BrowserWindow, rect: CanvasRect): Promise<void> {
  if (!session.visible || win.isDestroyed() || win.isMinimized()) return;
  if (rect.width < 10 || rect.height < 10) return;
  const bounds = computeScreenBounds(win, rect);
  try {
    await session.cdp.send("Browser.setWindowBounds", {
      windowId: session.windowId,
      bounds: { ...bounds, windowState: "normal" },
    });
  } catch {
    // Ignore transient CDP errors while Chrome is closing/minimizing.
  }
}

async function setWindowState(session: DockSession, windowState: "normal" | "minimized"): Promise<void> {
  try {
    await session.cdp.send("Browser.setWindowBounds", {
      windowId: session.windowId,
      bounds: { windowState },
    });
  } catch {
    // Ignore transient CDP errors.
  }
}

export function attachDockWindowListeners(win: BrowserWindow): void {
  lastMainWindow = win;
  if (attachedWindows.has(win)) return;
  attachedWindows.add(win);

  const syncAll = () => {
    if (!lastRect || win.isDestroyed()) return;
    for (const session of sessions.values()) {
      void applyBounds(session, win, lastRect);
    }
  };

  win.on("move", syncAll);
  win.on("resize", syncAll);
  win.on("focus", () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    for (const session of sessions.values()) {
      if (!session.visible || session.page.isClosed()) continue;
      if (lastRect) void applyBounds(session, win, lastRect);
      void session.cdp.send("Page.bringToFront").catch(() => {});
    }
  });
  win.on("minimize", () => {
    for (const session of sessions.values()) {
      void setWindowState(session, "minimized");
    }
  });
  win.on("restore", () => {
    for (const session of sessions.values()) {
      if (session.visible && lastRect) {
        void applyBounds(session, win, lastRect);
      }
    }
  });
  win.on("closed", () => {
    for (const session of sessions.values()) {
      void session.context.close().catch(() => {});
    }
    sessions.clear();
  });
}

export function syncDockBounds(win: BrowserWindow | null, rect: CanvasRect): void {
  lastRect = rect;
  if (win) {
    lastMainWindow = win;
    attachDockWindowListeners(win);
  }
  const targetWin = win ?? lastMainWindow;
  if (!targetWin || targetWin.isDestroyed()) return;
  for (const session of sessions.values()) {
    void applyBounds(session, targetWin, rect);
  }
}

export function dockStatus(userId: number): { active: boolean; url: string | null } {
  const s = sessions.get(userId);
  if (!s || s.page.isClosed()) {
    sessions.delete(userId);
    return { active: false, url: null };
  }
  return { active: true, url: s.page.url() };
}

export async function setDockVisible(win: BrowserWindow | null, userId: number, visible: boolean): Promise<void> {
  const s = sessions.get(userId);
  if (!s || s.page.isClosed()) return;
  s.visible = visible;
  const targetWin = win ?? lastMainWindow;
  if (!visible) {
    await setWindowState(s, "minimized");
  } else {
    if (targetWin && !targetWin.isDestroyed() && lastRect) {
      await applyBounds(s, targetWin, lastRect);
    } else {
      await setWindowState(s, "normal");
    }
    await s.cdp.send("Page.bringToFront").catch(() => {});
  }
}

export async function openDockedChrome(
  win: BrowserWindow | null,
  userId: number,
  url: string,
  profilesRoot: string,
  rect?: CanvasRect,
): Promise<{ url: string; title: string }> {
  if (win) {
    lastMainWindow = win;
    attachDockWindowListeners(win);
  }
  if (rect) lastRect = rect;
  const targetUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;

  const existing = sessions.get(userId);
  if (existing && !existing.page.isClosed()) {
    existing.visible = true;
    await existing.page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 40000 });
    const targetWin = win ?? lastMainWindow;
    if (targetWin && lastRect) {
      await applyBounds(existing, targetWin, lastRect);
    }
    return { url: existing.page.url(), title: await existing.page.title() };
  }

  const profileDir = path.join(profilesRoot, `u${userId}`);
  mkdirSync(profileDir, { recursive: true });

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: "chrome",
    headless: false,
    viewport: null,
    ignoreDefaultArgs: ["--enable-automation", "--no-sandbox"],
    args: [`--app=${targetUrl}`],
  });
  await context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
  });

  const page = context.pages()[0] ?? (await context.newPage());
  const cdp = await context.newCDPSession(page);
  const { windowId } = (await cdp.send("Browser.getWindowForTarget")) as { windowId: number };

  const session: DockSession = {
    userId,
    context,
    page,
    cdp,
    windowId,
    visible: true,
  };
  sessions.set(userId, session);

  const cleanup = () => {
    if (sessions.get(userId) === session) {
      sessions.delete(userId);
    }
  };
  page.on("close", cleanup);
  context.on("close", cleanup);

  const targetWin = win ?? lastMainWindow;
  if (targetWin && lastRect) {
    await applyBounds(session, targetWin, lastRect);
  }

  return { url: page.url(), title: await page.title().catch(() => targetUrl) };
}

export async function evalDockedChrome(userId: number, expression: string): Promise<unknown> {
  const s = sessions.get(userId);
  if (!s || s.page.isClosed()) {
    throw new Error("Docked Chrome window is not open.");
  }
  return await s.page.evaluate(expression);
}

export async function closeDockedChrome(userId: number): Promise<void> {
  const s = sessions.get(userId);
  if (!s) return;
  sessions.delete(userId);
  await s.context.close().catch(() => {});
}
