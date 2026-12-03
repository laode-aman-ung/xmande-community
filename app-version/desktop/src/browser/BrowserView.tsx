import { useEffect, useRef, useState } from "react";
import { browserNextCommand, browserSubmitResult } from "../lib/api";
import { OPEN_BROWSER_URL_EVENT, takePendingBrowserUrl } from "../lib/uiEvents";
import { getUserItem, setUserItem } from "../lib/userStorage";
import type { WebviewElement } from "../types/webview";
import {
  type FillAnswer,
  buildFillFormScript,
  buildListFormFieldsScript,
  buildNextPageScript,
  buildReadPageScript,
} from "./browserScripts";

const PAGE_LOAD_TIMEOUT_MS = 40000;

/** Resolves once the page has stopped loading (redirects included, e.g. forms.gle → Google
 * Forms), or after a timeout — a slow page is still worth reading. */
function waitForStopLoading(webview: WebviewElement): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      webview.removeEventListener("did-stop-loading", done);
      resolve();
    };
    const timer = setTimeout(done, PAGE_LOAD_TIMEOUT_MS);
    webview.addEventListener("did-stop-loading", done);
  });
}

/** Each XMANDE user gets their own persistent web session (cookies, sign-ins): signing in
 * to Google once here keeps Gmail, YouTube, Drive and "Sign in with Google" sites signed
 * in across restarts — and another XMANDE user on this machine never sees those sign-ins. */
export function webPartitionFor(userId: number): string {
  return `persist:xone-u${userId}`;
}

/** Where the Assistant's browser commands run: this in-app browser, or the user's real
 * Chrome (a dedicated XMANDE profile, see electron/chromeControl.ts) for sites that need a
 * Google sign-in — Google refuses those inside embedded browsers. */
type BrowserMode = "in-app" | "chrome";
const MODE_KEY = "xone.browserMode";
type ChromeStatus = { available: boolean; state: "controlled" | "signing-in" | "closed" };

const isWebUrl = (u: string) => /^https?:\/\//i.test(u);

export default function BrowserView({ userId }: { userId: number }) {
  const [mode, setModeState] = useState<BrowserMode>(() => (getUserItem(MODE_KEY) === "chrome" ? "chrome" : "in-app"));
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const setMode = (next: BrowserMode) => {
    setUserItem(MODE_KEY, next);
    setModeState(next);
  };
  const [chrome, setChrome] = useState<ChromeStatus | null>(null);
  const [dockActive, setDockActive] = useState(false);
  const [chromeError, setChromeError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  const [url, setUrl] = useState(() => takePendingBrowserUrl() || "https://www.google.com");
  const [pendingUrl, setPendingUrl] = useState(url);
  const webviewRef = useRef<WebviewElement | null>(null);
  // <webview> methods (loadURL, executeJavaScript) only work after its first dom-ready.
  const readyRef = useRef<Promise<void> | null>(null);
  if (readyRef.current === null) {
    readyRef.current = new Promise<void>((resolve) => {
      const attach = () => {
        const webview = webviewRef.current;
        if (!webview) return void setTimeout(attach, 50);
        webview.addEventListener("dom-ready", () => resolve(), { once: true });
      };
      attach();
    });
  }

  // Keep the address bar synchronized when the user clicks links or signs in.
  useEffect(() => {
    const webview = webviewRef.current;
    if (!webview) return;
    const onNavigate = (event: Event) => {
      const nextUrl = (event as Event & { url?: string }).url;
      if (nextUrl && modeRef.current === "in-app") setPendingUrl(nextUrl);
    };
    webview.addEventListener("did-navigate", onNavigate);
    webview.addEventListener("did-navigate-in-page", onNavigate);
    const onOpenUrl = (event: Event) => {
      const next = (event as CustomEvent<{ url?: string }>).detail?.url;
      if (!next) return;
      takePendingBrowserUrl();
      setPendingUrl(next);
      setUrl(next);
      void readyRef.current?.then(() => webview.loadURL(next));
    };
    window.addEventListener(OPEN_BROWSER_URL_EVENT, onOpenUrl);
    return () => {
      webview.removeEventListener("did-navigate", onNavigate);
      webview.removeEventListener("did-navigate-in-page", onNavigate);
      window.removeEventListener(OPEN_BROWSER_URL_EVENT, onOpenUrl);
    };
  }, []);

  useEffect(() => {
    if (mode !== "chrome") {
      void window.xone.chrome.dockVisible(userId, false).catch(() => {});
      return;
    }
    let cancelled = false;
    void window.xone.chrome.dockVisible(userId, true).catch(() => {});
    const refresh = () => {
      window.xone.chrome
        .status(userId)
        .then((s) => {
          if (!cancelled) setChrome(s);
        })
        .catch(() => {});
      window.xone.chrome
        .dockStatus(userId)
        .then((d) => {
          if (!cancelled) setDockActive(d.active);
        })
        .catch(() => {});
    };
    refresh();
    const id = setInterval(refresh, 1500);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [mode, userId]);

  useEffect(() => {
    if (mode !== "chrome") return;
    const el = canvasRef.current;
    if (!el) return;
    const sync = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 10 && r.height > 10) {
        void window.xone.chrome.dockSync({ x: r.left, y: r.top, width: r.width, height: r.height }).catch(() => {});
      }
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    window.addEventListener("resize", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", sync);
    };
  }, [mode]);

  // Long-poll agent-core for Assistant browser commands (open_page, read_page,
  // list_form_fields, fill_form, next_page) and run them in the chosen browser, without
  // exposing any bridge API or token to the web page.
  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    // The same page scripts run in either browser; only opening a page and running a
    // script differ.
    const inApp = {
      async open(target: string) {
        const webview = webviewRef.current;
        if (!webview) throw new Error("Browser webview is not ready.");
        await readyRef.current;
        setPendingUrl(target);
        const stopped = waitForStopLoading(webview);
        // loadURL rejects on some redirects (ERR_ABORTED) even though the final page loads,
        // so completion is judged by did-stop-loading instead.
        webview.loadURL(target).catch(() => {});
        await stopped;
        return { url: webview.getURL(), title: webview.getTitle() };
      },
      async run(script: string, userGesture: boolean) {
        const webview = webviewRef.current;
        if (!webview) throw new Error("Browser webview is not ready.");
        await readyRef.current;
        return webview.executeJavaScript(script, userGesture);
      },
    };
    const inChrome = {
      open(target: string) {
        setPendingUrl(target);
        const r = canvasRef.current?.getBoundingClientRect();
        const rect = r && r.width > 10 && r.height > 10 ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined;
        return window.xone.chrome.dockOpen(userId, target, rect);
      },
      run(script: string, _userGesture: boolean) {
        return window.xone.chrome.dockEval(userId, script);
      },
    };

    async function runCommand(action: string, payload: Record<string, unknown>): Promise<unknown> {
      const page = modeRef.current === "chrome" ? inChrome : inApp;
      if (action === "open_page") {
        const target = String(payload.url ?? "");
        if (!isWebUrl(target)) throw new Error("Only http(s) pages can be opened.");
        return page.open(target);
      }
      if (action === "next_page") return page.run(buildNextPageScript(), true);
      if (action === "read_page") {
        const maxChars = typeof payload.max_chars === "number" ? payload.max_chars : 15000;
        return page.run(buildReadPageScript(maxChars), false);
      }
      if (action === "list_form_fields") return page.run(buildListFormFieldsScript(), false);
      if (action === "fill_form") {
        const answers = Array.isArray(payload.answers) ? (payload.answers as FillAnswer[]) : [];
        // userGesture=true lets click() open Google Forms dropdowns/radios reliably,
        // while the script itself strictly never touches submit buttons.
        return page.run(buildFillFormScript(answers), true);
      }
      throw new Error(`Unknown browser command: ${action}`);
    }

    async function loop() {
      while (active && !controller.signal.aborted) {
        try {
          const cmd = await browserNextCommand(controller.signal);
          if (!cmd || !active) continue;
          try {
            const result = await runCommand(cmd.action, cmd.payload ?? {});
            await browserSubmitResult(cmd.id, { ok: true, result });
          } catch (err) {
            await browserSubmitResult(cmd.id, {
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            }).catch(() => {});
          }
        } catch (err) {
          if (!active || controller.signal.aborted) break;
          if (err instanceof DOMException && err.name === "AbortError") break;
          // Brief backoff when agent-core is restarting or temporarily unreachable.
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
    }

    void loop();
    return () => {
      active = false;
      controller.abort();
    };
  }, [userId]);

  function navigate() {
    let target = pendingUrl.trim();
    if (!target) return;
    if (!isWebUrl(target)) target = `https://${target}`;
    setPendingUrl(target);
    if (mode === "chrome") {
      setChromeError(null);
      const r = canvasRef.current?.getBoundingClientRect();
      const rect = r && r.width > 10 && r.height > 10 ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined;
      window.xone.chrome
        .dockOpen(userId, target, rect)
        .then(() => setDockActive(true))
        .catch((err) => setChromeError(err instanceof Error ? err.message : String(err)));
      return;
    }
    setUrl(target);
  }

  const chromeStatusText = !chrome
    ? "Checking Chrome…"
    : !chrome.available
      ? "Google Chrome (or Microsoft Edge) isn't installed on this computer."
      : chrome.state === "signing-in"
        ? "The sign-in window is open. Sign in to Google there, then close that Chrome window — the Assistant can't use Chrome until it's closed."
        : chrome.state === "controlled"
          ? "The Assistant's Chrome window is open."
          : "Chrome is closed. It opens by itself when the Assistant needs it.";

  const segment = (active: boolean, side: "left" | "right") => ({
    fontWeight: active ? 700 : 400,
    ...(side === "left"
      ? { borderTopRightRadius: 0, borderBottomRightRadius: 0 }
      : { borderTopLeftRadius: 0, borderBottomLeftRadius: 0 }),
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <div style={{ display: "flex", gap: 8, marginBottom: 8, alignItems: "center" }}>
        <div role="group" aria-label="Where the Assistant browses" style={{ display: "flex", flexShrink: 0 }}>
          <button
            onClick={() => setMode("in-app")}
            aria-pressed={mode === "in-app"}
            title="The Assistant uses this in-app browser"
            style={segment(mode === "in-app", "left")}
          >
            In-app
          </button>
          <button
            onClick={() => setMode("chrome")}
            aria-pressed={mode === "chrome"}
            title="The Assistant uses Google Chrome (a separate XMANDE profile), for sites that need a Google sign-in"
            style={segment(mode === "chrome", "right")}
          >
            Chrome
          </button>
        </div>
        {mode === "in-app" && (
          <>
            <button onClick={() => webviewRef.current?.goBack()}>&larr;</button>
            <button onClick={() => webviewRef.current?.goForward()}>&rarr;</button>
            <button onClick={() => webviewRef.current?.reload()}>&#x21bb;</button>
          </>
        )}
        <input
          style={{ flex: 1, minWidth: 0 }}
          value={pendingUrl}
          onChange={(e) => setPendingUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && navigate()}
        />
        <button onClick={navigate} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
          Go
        </button>
      </div>

      {mode === "chrome" && (
        <div
          id="browser-canvas"
          ref={canvasRef}
          style={{
            flex: 1,
            minHeight: 0,
            position: "relative",
            borderRadius: 6,
            border: "1px solid var(--x-border)",
            background: "var(--x-l0)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 20,
            textAlign: "center",
            overflow: "auto",
          }}
        >
          <h3 style={{ margin: "0 0 6px" }}>External Chrome CDP Window Docking</h3>
          <p style={{ margin: "0 0 12px", opacity: 0.85, maxWidth: 480, fontSize: 13 }}>
            Launches real Google Chrome (<code>channel: &apos;chrome&apos;</code>, <code>--app</code>,{" "}
            <code>--disable-blink-features=AutomationControlled</code>) docked over this canvas so Google sign-in works seamlessly.
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", marginBottom: 10 }}>
            <button type="button" onClick={navigate}>
              {dockActive ? "Navigate Docked Chrome" : "Launch Docked Chrome"}
            </button>
            {dockActive && (
              <button
                type="button"
                onClick={() => void window.xone.chrome.dockVisible(userId, true)}
              >
                Show / Focus Chrome
              </button>
            )}
            {dockActive && (
              <button
                type="button"
                onClick={() => void window.xone.chrome.dockClose(userId).then(() => setDockActive(false))}
              >
                Close Docked Chrome
              </button>
            )}
          </div>
          <p style={{ margin: 0, fontSize: 12, color: "var(--x-text-2)" }}>
            <strong>Status:</strong> {dockActive ? "Docked Chrome is active and synced." : chromeStatusText}
          </p>
          {chromeError && <p style={{ color: "var(--x-danger)", margin: "8px 0 0", fontSize: 12 }}>{chromeError}</p>}
        </div>
      )}

      <webview
        ref={webviewRef}
        src={url}
        partition={webPartitionFor(userId)}
        // "Sign in with Google" on other sites opens Google in a popup window. React's
        // types call this a boolean, but React only writes it to the DOM as a string.
        {...({ allowpopups: "true" } as object)}
        style={{ flex: 1, border: "none", display: mode === "chrome" ? "none" : undefined }}
      />
    </div>
  );
}
