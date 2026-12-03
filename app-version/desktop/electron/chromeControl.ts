/**
 * Tahap B: the Assistant works in the user's real Google Chrome (or Microsoft Edge) instead
 * of the in-app Browser, for sites that need a Google sign-in, which Google refuses inside
 * embedded browsers.
 *
 * - One dedicated profile per XMANDE user (<userData>/chrome-profiles/u<id>), never the
 *   user's everyday Chrome profile: the user signs in to Google there once, by hand.
 * - Controlled over --remote-debugging-pipe (the Chrome DevTools Protocol on the child
 *   process's own pipes), not a TCP port, so no web page or other program can reach it.
 * - Nothing is disguised. A pipe-controlled Chrome reports itself as automated
 *   (navigator.webdriver), and Google won't take a sign-in there — so signing in happens in
 *   the same profile opened as ordinary, uncontrolled Chrome (chromeSignIn). Once the user
 *   closes that window, the Assistant's controlled Chrome reuses the signed-in profile.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

const BROWSER_CANDIDATES = [
  path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Google\\Chrome\\Application\\chrome.exe"),
  path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Google\\Chrome\\Application\\chrome.exe"),
  path.join(process.env["LOCALAPPDATA"] ?? "", "Google\\Chrome\\Application\\chrome.exe"),
  path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft\\Edge\\Application\\msedge.exe"),
  path.join(process.env["ProgramFiles"] ?? "C:\\Program Files", "Microsoft\\Edge\\Application\\msedge.exe"),
];

const COMMAND_TIMEOUT_MS = 30000;
const PAGE_LOAD_TIMEOUT_MS = 40000;

export function findChromeExecutable(): string | null {
  return BROWSER_CANDIDATES.find((p) => p && existsSync(p)) ?? null;
}

type CdpMessage = { id?: number; method?: string; params?: Record<string, unknown>; sessionId?: string; result?: unknown; error?: { message: string } };

/** Minimal Chrome DevTools Protocol client over the --remote-debugging-pipe pipes. */
class CdpPipe {
  private nextId = 1;
  private buffer = "";
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private listeners = new Set<(msg: CdpMessage) => void>();
  closed = false;

  constructor(
    private readonly writer: Writable,
    reader: Readable,
  ) {
    reader.setEncoding("utf8");
    reader.on("data", (chunk: string) => this.onData(chunk));
    reader.on("close", () => this.close(new Error("Chrome was closed.")));
    writer.on("error", () => this.close(new Error("Chrome was closed.")));
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let end: number;
    while ((end = this.buffer.indexOf("\0")) !== -1) {
      const raw = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      let msg: CdpMessage;
      try {
        msg = JSON.parse(raw) as CdpMessage;
      } catch {
        continue;
      }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const entry = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(new Error(msg.error.message));
        else entry.resolve(msg.result);
      } else if (msg.method) {
        for (const listener of this.listeners) listener(msg);
      }
    }
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Chrome was closed."));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome did not answer ${method} in time.`));
      }, COMMAND_TIMEOUT_MS);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.writer.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }

  onEvent(listener: (msg: CdpMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(reason: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
  }
}

type TargetInfo = { targetId: string; type: string; url: string; title: string; attached: boolean };

/** One running Chrome (dedicated XMANDE profile) for one XMANDE user. */
class ChromeSession {
  private sessions = new Map<string, string>(); // targetId -> CDP sessionId
  /** The tab the Assistant opened last; used when no tab can be told apart as the active one. */
  private lastTargetId: string | null = null;

  constructor(
    readonly child: ChildProcess,
    readonly cdp: CdpPipe,
  ) {}

  get alive(): boolean {
    return !this.cdp.closed && this.child.exitCode === null;
  }

  private async pageTargets(): Promise<TargetInfo[]> {
    const { targetInfos } = await this.cdp.send<{ targetInfos: TargetInfo[] }>("Target.getTargets");
    return targetInfos.filter((t) => t.type === "page" && !t.url.startsWith("devtools://"));
  }

  private async sessionFor(targetId: string): Promise<string> {
    const existing = this.sessions.get(targetId);
    if (existing) return existing;
    const { sessionId } = await this.cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    this.sessions.set(targetId, sessionId);
    return sessionId;
  }

  private async evaluateIn(targetId: string, expression: string, userGesture: boolean): Promise<unknown> {
    const sessionId = await this.sessionFor(targetId);
    const res = await this.cdp.send<{ result: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } }>(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true, userGesture },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "Script error in Chrome");
    }
    return res.result.value;
  }

  /** The tab the user is looking at: focused, else visible, else the one XMANDE opened last. */
  private async activeTarget(): Promise<string> {
    const pages = await this.pageTargets();
    if (pages.length === 0) throw new Error("No Chrome tab is open.");
    const states = await Promise.all(
      pages.map(async (p) => {
        try {
          const v = (await this.evaluateIn(p.targetId, "({ f: document.hasFocus(), v: document.visibilityState })", false)) as { f: boolean; v: string };
          return { id: p.targetId, focused: v.f, visible: v.v === "visible" };
        } catch {
          return { id: p.targetId, focused: false, visible: false };
        }
      }),
    );
    const visible = states.filter((s) => s.visible);
    const pick =
      states.find((s) => s.focused) ??
      (visible.length === 1 ? visible[0] : undefined) ??
      visible.find((s) => s.id === this.lastTargetId) ??
      states.find((s) => s.id === this.lastTargetId) ??
      visible[0] ??
      states[0];
    return pick.id;
  }

  async evaluate(expression: string, userGesture: boolean): Promise<unknown> {
    return this.evaluateIn(await this.activeTarget(), expression, userGesture);
  }

  async open(url: string): Promise<{ url: string; title: string }> {
    let targetId = this.lastTargetId;
    const pages = await this.pageTargets();
    if (!targetId || !pages.some((p) => p.targetId === targetId)) {
      // Reuse the blank tab Chrome starts with; otherwise open a new tab for XMANDE.
      const blank = pages.find((p) => p.url === "about:blank" || p.url.startsWith("chrome://newtab"));
      targetId = blank ? blank.targetId : (await this.cdp.send<{ targetId: string }>("Target.createTarget", { url: "about:blank" })).targetId;
    }
    this.lastTargetId = targetId;
    const sessionId = await this.sessionFor(targetId);
    await this.cdp.send("Page.enable", {}, sessionId);
    await this.cdp.send("Target.activateTarget", { targetId });
    const loaded = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        off();
        resolve();
      }, PAGE_LOAD_TIMEOUT_MS);
      const off = this.cdp.onEvent((msg) => {
        if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    });
    const nav = await this.cdp.send<{ errorText?: string }>("Page.navigate", { url }, sessionId);
    if (nav.errorText) throw new Error(`Chrome could not open the page: ${nav.errorText}`);
    await loaded;
    const info = (await this.evaluateIn(targetId, "({ url: location.href, title: document.title })", false)) as { url: string; title: string };
    return info;
  }
}

const running = new Map<number, ChromeSession>();
/** Ordinary (uncontrolled) Chrome windows opened for signing in, per XMANDE user. */
const signInWindows = new Map<number, ChildProcess>();

function profileDirFor(userId: number, profilesRoot: string): string {
  const dir = path.join(profilesRoot, `u${userId}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function launch(userId: number, profilesRoot: string): ChromeSession {
  const exe = findChromeExecutable();
  if (!exe) throw new Error("Google Chrome (or Microsoft Edge) isn't installed on this computer.");
  const profileDir = profileDirFor(userId, profilesRoot);
  const child = spawn(
    exe,
    [
      `--user-data-dir=${profileDir}`,
      "--remote-debugging-pipe",
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], windowsHide: false },
  );
  const cdp = new CdpPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
  const session = new ChromeSession(child, cdp);
  child.on("exit", () => {
    cdp.close(new Error("Chrome was closed."));
    if (running.get(userId) === session) running.delete(userId);
  });
  running.set(userId, session);
  return session;
}

async function sessionFor(userId: number, profilesRoot: string): Promise<ChromeSession> {
  const existing = running.get(userId);
  if (existing?.alive) return existing;
  const signIn = signInWindows.get(userId);
  if (signIn && signIn.exitCode === null) {
    // Chrome allows one process per profile; a second launch would just hand over to it.
    throw new Error(
      "XMANDE's Chrome sign-in window is still open. Finish signing in, close that Chrome window, then try again.",
    );
  }
  const session = launch(userId, profilesRoot);
  // Wait until the browser answers on the pipe.
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      await session.cdp.send("Browser.getVersion");
      return session;
    } catch (err) {
      if (!session.alive || Date.now() > deadline) {
        throw new Error(`Couldn't start Chrome: ${err instanceof Error ? err.message : String(err)}`);
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
}

export async function chromeOpen(userId: number, url: string, profilesRoot: string): Promise<{ url: string; title: string }> {
  if (!/^https?:\/\//i.test(url)) throw new Error("Only http(s) pages can be opened.");
  return (await sessionFor(userId, profilesRoot)).open(url);
}

export async function chromeEval(userId: number, expression: string, userGesture: boolean): Promise<unknown> {
  const session = running.get(userId);
  if (!session?.alive) {
    throw new Error("XMANDE's Chrome isn't open. Open the page first (open_page), or press 'Open Chrome' in the Browser app.");
  }
  return session.evaluate(expression, userGesture);
}

/** Opens the user's XMANDE Chrome profile as ordinary Chrome — no control channel at all — on
 * Google's sign-in page. The Assistant's controlled Chrome is closed first (same profile). */
export async function chromeSignIn(userId: number, profilesRoot: string): Promise<void> {
  const exe = findChromeExecutable();
  if (!exe) throw new Error("Google Chrome (or Microsoft Edge) isn't installed on this computer.");
  const controlled = running.get(userId);
  if (controlled?.alive) {
    await controlled.cdp.send("Browser.close").catch(() => {});
    await new Promise<void>((resolve) => {
      if (controlled.child.exitCode !== null) return resolve();
      const timer = setTimeout(resolve, 5000);
      controlled.child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  const existing = signInWindows.get(userId);
  if (existing && existing.exitCode === null) return; // already open
  const child = spawn(
    exe,
    [`--user-data-dir=${profileDirFor(userId, profilesRoot)}`, "--no-first-run", "--no-default-browser-check", "https://accounts.google.com/"],
    { stdio: "ignore", detached: false },
  );
  signInWindows.set(userId, child);
  child.on("exit", () => {
    if (signInWindows.get(userId) === child) signInWindows.delete(userId);
  });
}

export function chromeState(userId: number): "controlled" | "signing-in" | "closed" {
  if (running.get(userId)?.alive) return "controlled";
  const signIn = signInWindows.get(userId);
  return signIn && signIn.exitCode === null ? "signing-in" : "closed";
}

