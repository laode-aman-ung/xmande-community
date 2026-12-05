export interface XoneBridge {
  /** Secret agent-core requires on every request (X-XMANDE-Token header). */
  agentToken: string;
  /** Local TCP port agent-core is listening on (defaults to 8765, auto-picks a free port if busy). */
  agentPort?: number;
  /** Host OS platform from Electron (e.g. "win32", "darwin", "linux"). */
  platform?: string;
  selectDirectory(): Promise<string | null>;
  selectFile(): Promise<string | null>;
  getHomeDir(): Promise<string>;
  selectSavePath(defaultName: string, filters?: { name: string; extensions: string[] }[]): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  openPath(filePath: string): Promise<string>;
  /** The Assistant's work in the user's real Chrome (dedicated XMANDE profile). */
  chrome: {
    status(userId: number): Promise<{ available: boolean; state: "controlled" | "signing-in" | "closed" }>;
    /** Opens the XMANDE Chrome profile as ordinary, uncontrolled Chrome on Google's sign-in page. */
    signIn(userId: number): Promise<void>;
    open(userId: number, url: string): Promise<{ url: string; title: string }>;
    evaluate(userId: number, expression: string, userGesture?: boolean): Promise<unknown>;
    dockStatus(userId: number): Promise<{ active: boolean; url: string | null }>;
    dockOpen(
      userId: number,
      url: string,
      rect?: { x: number; y: number; width: number; height: number },
    ): Promise<{ url: string; title: string }>;
    dockSync(rect: { x: number; y: number; width: number; height: number }): Promise<void>;
    dockVisible(userId: number, visible: boolean): Promise<void>;
    dockEval(userId: number, expression: string): Promise<unknown>;
    dockClose(userId: number): Promise<void>;
  };
  saveFile(defaultName: string, dataUrl: string): Promise<string | null>;
  printers: {
    list(): Promise<{ name: string; displayName: string; isDefault: boolean }[]>;
    printHtml(html: string, deviceName?: string): Promise<{ success: boolean; error?: string }>;
  };
  minimizeWindow(): Promise<void>;
  toggleMaximizeWindow(): Promise<void>;
  closeWindow(): Promise<void>;
  /** target "display2": full screen on the second monitor (projector / HDMI TV) when there is one. */
  openShareWindow(title: string, html: string, target?: "window" | "display2"): Promise<{ windowTitle: string; onDisplay2?: boolean }>;
  countDisplays(): Promise<number>;
  extendDisplays(): Promise<number>;
  onDisplaysChanged(callback: (count: number) => void): () => void;
  openWirelessDisplay(): Promise<void>;
  miracastDiscover(timeoutMs?: number): Promise<{ id: string; name: string; kind: "miracast" | "dlna" }[]>;
  miracastStart(payload: {
    deviceId: string;
    deviceName: string;
    title: string;
    html: string;
  }): Promise<{ deviceName: string; title: string }>;
  miracastStop(): Promise<void>;
  miracastStatus(): Promise<{ active: boolean; deviceId?: string; deviceName?: string; title?: string }>;
  onMiracastStopped(callback: (reason?: string) => void): () => void;
  htmlToPdfBase64(html: string): Promise<string>;
  /** Windows Hello (fingerprint, face or Windows PIN) is set up on this PC. */
  helloAvailable(): Promise<boolean>;
  helloVerify(message: string): Promise<boolean>;
  /** This device's fingerprint sign-in key, stored encrypted by Windows. */
  deviceKeySave(phone: string, key: string): Promise<void>;
  /** Asks Windows Hello first; null when there's no key or the check failed. */
  deviceKeyUnlock(phone: string): Promise<string | null>;
  deviceKeyHas(phone: string): Promise<boolean>;
  deviceKeyClear(phone: string): Promise<void>;
  closeShareWindow(target?: "window" | "display2"): Promise<void>;
  syncSharePage(index: number, slotId?: string): Promise<void>;
  syncShareScroll(rx: number, ry: number, slotId?: string): Promise<void>;
  syncShareHtml(html: string, slotId?: string): Promise<void>;
  onSharePageChanged(callback: (index: number) => void): () => void;
  onShareWindowClosed(callback: (target: "window" | "display2") => void): () => void;
  showMenu(key: string, x: number, y: number): Promise<{ action: "open-file"; path: string } | null>;
  showFileMenu(path: string, isDir: boolean, x: number, y: number): Promise<void>;
  onFileContextAction(callback: (action: { action: string; path: string }) => void): () => void;
  onTextContextAction(
    callback: (payload: { action: "ask" | "note" | "task" | "search"; text: string }) => void,
  ): () => void;
  getUpdateState(): Promise<AppUpdateState>;
  checkForUpdate(): Promise<AppUpdateState>;
  installUpdate(): Promise<void>;
  onUpdateState(callback: (state: AppUpdateState) => void): () => void;
}

export interface AppUpdateState {
  status: "idle" | "checking" | "available" | "downloading" | "installing" | "error";
  version?: string;
  build?: string;
  url?: string;
  progress?: number;
  error?: string;
}

declare global {
  interface Window {
    xone: XoneBridge;
  }
}

export {};
