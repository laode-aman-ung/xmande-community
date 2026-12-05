/**
 * Preload script. The renderer talks to agent-core and xone_server directly
 * over HTTP/WebSocket (safe without a privileged bridge); what it can't do
 * unprivileged is show a native folder picker or control the (frameless)
 * window chrome, so those are the things exposed here.
 */
import { contextBridge, ipcRenderer } from "electron";

// Per-launch secret agent-core requires on every request (see main.ts); handed to
// this window only, via its command line.
const agentToken =
  process.argv.find((arg) => arg.startsWith("--xone-agent-token="))?.slice("--xone-agent-token=".length) ||
  (ipcRenderer.sendSync("get-agent-token") as string) ||
  "";
const agentPortRaw =
  process.argv.find((arg) => arg.startsWith("--xone-agent-port="))?.slice("--xone-agent-port=".length) ||
  String(ipcRenderer.sendSync("get-agent-port") ?? "8765");
const agentPort = Number.parseInt(agentPortRaw, 10) || 8765;

contextBridge.exposeInMainWorld("xone", {
  agentToken,
  agentPort,
  platform: process.platform,
  selectDirectory: (): Promise<string | null> => ipcRenderer.invoke("select-directory"),
  selectFile: (): Promise<string | null> => ipcRenderer.invoke("select-file"),
  getHomeDir: (): Promise<string> => ipcRenderer.invoke("get-home-dir"),
  selectSavePath: (
    defaultName: string,
    filters?: { name: string; extensions: string[] }[],
  ): Promise<string | null> => ipcRenderer.invoke("select-save-path", { defaultName, filters }),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("open-external", url),
  openPath: (filePath: string): Promise<string> => ipcRenderer.invoke("open-path", filePath),
  chrome: {
    status: (userId: number): Promise<{ available: boolean; state: "controlled" | "signing-in" | "closed" }> =>
      ipcRenderer.invoke("chrome-status", userId),
    signIn: (userId: number): Promise<void> => ipcRenderer.invoke("chrome-sign-in", userId),
    open: (userId: number, url: string): Promise<{ url: string; title: string }> =>
      ipcRenderer.invoke("chrome-open", userId, url),
    evaluate: (userId: number, expression: string, userGesture = false): Promise<unknown> =>
      ipcRenderer.invoke("chrome-eval", userId, expression, userGesture),
    dockStatus: (userId: number): Promise<{ active: boolean; url: string | null }> =>
      ipcRenderer.invoke("chrome-dock-status", userId),
    dockOpen: (
      userId: number,
      url: string,
      rect?: { x: number; y: number; width: number; height: number },
    ): Promise<{ url: string; title: string }> => ipcRenderer.invoke("chrome-dock-open", userId, url, rect),
    dockSync: (rect: { x: number; y: number; width: number; height: number }): Promise<void> =>
      ipcRenderer.invoke("chrome-dock-sync", rect),
    dockVisible: (userId: number, visible: boolean): Promise<void> =>
      ipcRenderer.invoke("chrome-dock-visible", userId, visible),
    dockEval: (userId: number, expression: string): Promise<unknown> =>
      ipcRenderer.invoke("chrome-dock-eval", userId, expression),
    dockClose: (userId: number): Promise<void> => ipcRenderer.invoke("chrome-dock-close", userId),
  },
  saveFile: (defaultName: string, dataUrl: string): Promise<string | null> =>
    ipcRenderer.invoke("save-file", { defaultName, dataUrl }),
  printers: {
    list: (): Promise<{ name: string; displayName: string; isDefault: boolean }[]> =>
      ipcRenderer.invoke("printers-list"),
    printHtml: (html: string, deviceName?: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke("printers-print-html", { html, deviceName }),
  },
  minimizeWindow: (): Promise<void> => ipcRenderer.invoke("window-minimize"),
  toggleMaximizeWindow: (): Promise<void> => ipcRenderer.invoke("window-toggle-maximize"),
  closeWindow: (): Promise<void> => ipcRenderer.invoke("window-close"),
  openShareWindow: (title: string, html: string, target: "window" | "display2" = "window"): Promise<{ windowTitle: string; onDisplay2?: boolean }> =>
    ipcRenderer.invoke("open-share-window", { title, html, target }),
  countDisplays: (): Promise<number> => ipcRenderer.invoke("count-displays"),
  extendDisplays: (): Promise<number> => ipcRenderer.invoke("extend-displays"),
  onDisplaysChanged: (callback: (count: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, count: number) => callback(count);
    ipcRenderer.on("displays-changed", listener);
    return () => ipcRenderer.removeListener("displays-changed", listener);
  },
  openWirelessDisplay: (): Promise<void> => ipcRenderer.invoke("open-wireless-display"),
  miracastDiscover: (timeoutMs?: number): Promise<{ id: string; name: string; kind: "miracast" | "dlna" }[]> =>
    ipcRenderer.invoke("miracast-discover", timeoutMs),
  miracastStart: (payload: {
    deviceId: string;
    deviceName: string;
    title: string;
    html: string;
  }): Promise<{ deviceName: string; title: string }> => ipcRenderer.invoke("miracast-start", payload),
  miracastStop: (): Promise<void> => ipcRenderer.invoke("miracast-stop"),
  miracastStatus: (): Promise<{ active: boolean; deviceId?: string; deviceName?: string; title?: string }> =>
    ipcRenderer.invoke("miracast-status"),
  onMiracastStopped: (callback: (reason?: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, reason?: string) => callback(reason);
    ipcRenderer.on("miracast-stopped", listener);
    return () => ipcRenderer.removeListener("miracast-stopped", listener);
  },
  htmlToPdfBase64: (html: string): Promise<string> => ipcRenderer.invoke("html-to-pdf", html),
  helloAvailable: (): Promise<boolean> => ipcRenderer.invoke("hello-available"),
  helloVerify: (message: string): Promise<boolean> => ipcRenderer.invoke("hello-verify", message),
  deviceKeySave: (phone: string, key: string): Promise<void> => ipcRenderer.invoke("device-key-save", phone, key),
  deviceKeyUnlock: (phone: string): Promise<string | null> => ipcRenderer.invoke("device-key-unlock", phone),
  deviceKeyHas: (phone: string): Promise<boolean> => ipcRenderer.invoke("device-key-has", phone),
  deviceKeyClear: (phone: string): Promise<void> => ipcRenderer.invoke("device-key-clear", phone),
  closeShareWindow: (target?: "window" | "display2"): Promise<void> => ipcRenderer.invoke("close-share-window", target),
  syncSharePage: (index: number, slotId?: string): Promise<void> => ipcRenderer.invoke("sync-share-page", { index, slotId }),
  syncShareScroll: (rx: number, ry: number, slotId?: string): Promise<void> =>
    ipcRenderer.invoke("sync-share-scroll", { rx, ry, slotId }),
  syncShareHtml: (html: string, slotId?: string): Promise<void> => ipcRenderer.invoke("sync-share-html", { html, slotId }),
  onSharePageChanged: (callback: (index: number) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, index: number) => callback(index);
    ipcRenderer.on("share-page-changed", listener);
    return () => ipcRenderer.removeListener("share-page-changed", listener);
  },
  onShareWindowClosed: (callback: (target: "window" | "display2") => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, target: "window" | "display2") => callback(target);
    ipcRenderer.on("share-window-closed", listener);
    return () => ipcRenderer.removeListener("share-window-closed", listener);
  },
  showMenu: (key: string, x: number, y: number): Promise<{ action: "open-file"; path: string } | null> =>
    ipcRenderer.invoke("show-menu", key, x, y),
  showFileMenu: (fsPath: string, isDir: boolean, x: number, y: number): Promise<void> =>
    ipcRenderer.invoke("show-file-menu", { path: fsPath, isDir, x, y }),
  onFileContextAction: (callback: (action: { action: string; path: string }) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { action: string; path: string }) =>
      callback(payload);
    ipcRenderer.on("file-context-action", listener);
    return () => ipcRenderer.removeListener("file-context-action", listener);
  },
  onTextContextAction: (
    callback: (payload: { action: "ask" | "note" | "task" | "search"; text: string }) => void,
  ): (() => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: { action: "ask" | "note" | "task" | "search"; text: string },
    ) => callback(payload);
    ipcRenderer.on("text-context-action", listener);
    return () => ipcRenderer.removeListener("text-context-action", listener);
  },
  getUpdateState: () => ipcRenderer.invoke("app-update-state"),
  checkForUpdate: () => ipcRenderer.invoke("app-update-check"),
  installUpdate: (): Promise<void> => ipcRenderer.invoke("app-update-install"),
  onUpdateState: (callback: (state: unknown) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: unknown) => callback(state);
    ipcRenderer.on("app-update-state", listener);
    return () => ipcRenderer.removeListener("app-update-state", listener);
  },
});
