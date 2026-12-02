import { app, BrowserWindow } from "electron";
import { ChildProcess, spawn } from "node:child_process";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface MiracastDevice {
  id: string;
  name: string;
  kind: "miracast" | "dlna";
}

export interface MiracastStatus {
  active: boolean;
  deviceId?: string;
  deviceName?: string;
  title?: string;
}

const STREAM_WIDTH = 1280;
const STREAM_HEIGHT = 720;
const STREAM_FPS = 10;

let miracastWindow: BrowserWindow | null = null;
let miracastProc: ChildProcess | null = null;
let activeStatus: MiracastStatus = { active: false };
let stopCallback: ((reason?: string) => void) | null = null;
let writingBackpressure = false;

function cscPath(): string {
  return "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe";
}

async function ensureMiracastExe(): Promise<string> {
  if (process.platform !== "win32") {
    throw new Error("Built-in Miracast is only supported on Windows.");
  }

  // 1) Pre-built in dist-electron/ (note: __dirname is dist-electron/miracast/)
  const exeCandidates = [
    path.join(__dirname, "xone-miracast.exe"),
    path.join(__dirname, "..", "xone-miracast.exe"),
  ];
  const bundledExe = exeCandidates.find((p) => existsSync(p));
  if (bundledExe) return bundledExe;

  // 2) On-demand compile into userData if running without pre-built exe
  const cachedExe = path.join(app.getPath("userData"), "xone-miracast.exe");
  if (existsSync(cachedExe)) return cachedExe;

  const csCandidates = [
    path.join(__dirname, "..", "..", "electron", "miracast", "MiracastHelper.cs"),
    path.join(__dirname, "..", "electron", "miracast", "MiracastHelper.cs"),
    path.join(__dirname, "MiracastHelper.cs"),
  ];
  const csPath = csCandidates.find((p) => existsSync(p));
  if (!csPath) {
    throw new Error("MiracastHelper.cs not found.");
  }
  const csc = cscPath();
  if (!existsSync(csc)) {
    throw new Error(".NET Framework C# compiler (csc.exe) not found.");
  }

  const fxDir = path.dirname(csc);
  const winmdDir = "C:\\Windows\\System32\\WinMetadata";
  const args = [
    "/nologo",
    "/optimize+",
    "/target:exe",
    `/out:${cachedExe}`,
    `/r:${path.join(fxDir, "System.Runtime.dll")}`,
    `/r:${path.join(fxDir, "System.Runtime.WindowsRuntime.dll")}`,
    `/r:${path.join(fxDir, "System.Runtime.InteropServices.WindowsRuntime.dll")}`,
    `/r:${path.join(winmdDir, "Windows.Devices.winmd")}`,
    `/r:${path.join(winmdDir, "Windows.Foundation.winmd")}`,
    `/r:${path.join(winmdDir, "Windows.Media.winmd")}`,
    `/r:${path.join(winmdDir, "Windows.Storage.winmd")}`,
    csPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const child = spawn(csc, args, { windowsHide: true });
    let errText = "";
    child.stderr.on("data", (d) => {
      errText += String(d);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(errText.trim() || `csc.exe exited with code ${code}`));
    });
  });

  return cachedExe;
}

export async function discoverMiracastDevices(timeoutMs = 4000): Promise<MiracastDevice[]> {
  const exe = await ensureMiracastExe();
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(exe, ["discover", "--timeout", String(timeoutMs)], {
      windowsHide: true,
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => {
      out += String(d);
    });
    child.stderr.on("data", (d) => {
      err += String(d);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim() || out.trim() || `Miracast discovery failed (${code})`));
    });
  });

  if (!stdout) return [];
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed) ? parsed : [];
}

function sendFrame(buf: Buffer): void {
  if (!miracastProc || !miracastProc.stdin || miracastProc.stdin.destroyed || writingBackpressure) return;
  const expectedBytes = STREAM_WIDTH * STREAM_HEIGHT * 4;
  if (buf.length !== expectedBytes) return;

  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(buf.length, 0);
  const ok1 = miracastProc.stdin.write(header);
  const ok2 = miracastProc.stdin.write(buf);
  if (!ok1 || !ok2) {
    writingBackpressure = true;
    miracastProc.stdin.once("drain", () => {
      writingBackpressure = false;
    });
  }
}

export async function stopMiracast(reason?: string): Promise<void> {
  const wasActive = activeStatus.active;
  activeStatus = { active: false };
  writingBackpressure = false;

  if (miracastProc) {
    const proc = miracastProc;
    miracastProc = null;
    try {
      proc.stdin?.end();
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (!proc.killed) {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      }
    }, 800);
  }

  if (miracastWindow && !miracastWindow.isDestroyed()) {
    miracastWindow.destroy();
  }
  miracastWindow = null;

  if (wasActive) {
    stopCallback?.(reason);
  }
}

export async function startMiracastOutView(payload: {
  deviceId: string;
  deviceName: string;
  title: string;
  html: string;
  onStopped?: (reason?: string) => void;
}): Promise<{ deviceName: string; title: string }> {
  await stopMiracast();
  stopCallback = payload.onStopped ?? null;

  const exe = await ensureMiracastExe();
  const sharePath = path.join(os.tmpdir(), "xone-miracast-view.html");
  await fs.writeFile(sharePath, payload.html, "utf-8");

  const win = new BrowserWindow({
    width: STREAM_WIDTH,
    height: STREAM_HEIGHT,
    show: false,
    useContentSize: true,
    backgroundColor: "#111111",
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  miracastWindow = win;
  win.webContents.setFrameRate(STREAM_FPS);

  win.webContents.on("paint", (_event, _dirty, image) => {
    const size = image.getSize();
    const normalized =
      size.width === STREAM_WIDTH && size.height === STREAM_HEIGHT
        ? image
        : image.resize({ width: STREAM_WIDTH, height: STREAM_HEIGHT });
    sendFrame(normalized.toBitmap());
  });

  await win.loadFile(sharePath);

  const proc = spawn(
    exe,
    ["stream", payload.deviceId, String(STREAM_WIDTH), String(STREAM_HEIGHT), String(STREAM_FPS)],
    { windowsHide: true },
  );
  miracastProc = proc;

  // Push an initial frame right after spawn so the helper has real Out-View pixels ready
  try {
    const initial = await win.webContents.capturePage();
    const size = initial.getSize();
    const normalized =
      size.width === STREAM_WIDTH && size.height === STREAM_HEIGHT
        ? initial
        : initial.resize({ width: STREAM_WIDTH, height: STREAM_HEIGHT });
    sendFrame(normalized.toBitmap());
  } catch {
    // ignore
  }

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let lineBuf = "";
    let lastStage = "initializing";
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`Timed out connecting to Wireless Display (at ${lastStage}).`));
      }
    }, 60000);

    const handleLine = (line: string) => {
      if (!line.trim()) return;
      try {
        const msg = JSON.parse(line) as { event?: string; message?: string };
        if (msg.event === "stage" && msg.message) {
          lastStage = msg.message;
        } else if (msg.event === "connected" && !settled) {
          settled = true;
          clearTimeout(timer);
          activeStatus = {
            active: true,
            deviceId: payload.deviceId,
            deviceName: payload.deviceName || msg.message || "Wireless Display",
            title: payload.title || "Out-View",
          };
          resolve();
        } else if (msg.event === "error") {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new Error(msg.message || "Miracast connection failed."));
          } else {
            void stopMiracast(msg.message || "Wireless Display reported an error.");
          }
        } else if (msg.event === "stopped") {
          void stopMiracast(msg.message || "Wireless Display disconnected.");
        }
      } catch {
        // ignore non-JSON output
      }
    };

    proc.stdout?.on("data", (chunk) => {
      lineBuf += String(chunk);
      let nl = lineBuf.indexOf("\n");
      while (nl >= 0) {
        const line = lineBuf.slice(0, nl);
        lineBuf = lineBuf.slice(nl + 1);
        handleLine(line);
        nl = lineBuf.indexOf("\n");
      }
    });

    proc.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      } else {
        void stopMiracast(err.message || "Wireless Display helper process failed.");
      }
    });

    proc.on("exit", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error("Wireless Display disconnected before starting."));
      } else {
        void stopMiracast("Wireless Display disconnected.");
      }
    });
  }).catch(async (err) => {
    await stopMiracast();
    throw err;
  });

  // Send initial frame once connected so the TV immediately gets the rendered Out-View
  if (miracastWindow && !miracastWindow.isDestroyed()) {
    try {
      const img = await miracastWindow.webContents.capturePage();
      const size = img.getSize();
      const normalized =
        size.width === STREAM_WIDTH && size.height === STREAM_HEIGHT
          ? img
          : img.resize({ width: STREAM_WIDTH, height: STREAM_HEIGHT });
      sendFrame(normalized.toBitmap());
    } catch {
      // ignore
    }
  }

  return {
    deviceName: activeStatus.deviceName ?? payload.deviceName,
    title: activeStatus.title ?? payload.title,
  };
}

export function getMiracastStatus(): MiracastStatus {
  return { ...activeStatus };
}

export async function syncMiracastPage(safeIdx: number, slotId?: string): Promise<void> {
  if (!miracastWindow || miracastWindow.isDestroyed()) return;
  const script = slotId
    ? `if (typeof window.__xoneSetSlotPage === "function") window.__xoneSetSlotPage(${JSON.stringify(slotId)}, ${safeIdx}); else if (typeof window.__xoneSetPage === "function") window.__xoneSetPage(${safeIdx});`
    : `if (typeof window.__xoneSetPage === "function") window.__xoneSetPage(${safeIdx});`;
  await miracastWindow.webContents.executeJavaScript(script).catch(() => {});
}

export async function syncMiracastScroll(rx: number, ry: number, slotId?: string): Promise<void> {
  if (!miracastWindow || miracastWindow.isDestroyed()) return;
  const script = slotId
    ? `if (typeof window.__xoneSetSlotScroll === "function") window.__xoneSetSlotScroll(${JSON.stringify(slotId)}, ${rx}, ${ry}); else if (typeof window.__xoneSetScroll === "function") window.__xoneSetScroll(${rx}, ${ry});`
    : `if (typeof window.__xoneSetScroll === "function") window.__xoneSetScroll(${rx}, ${ry});`;
  await miracastWindow.webContents.executeJavaScript(script).catch(() => {});
}

export async function syncMiracastHtml(encodedHtml: string, slotId?: string): Promise<void> {
  if (!miracastWindow || miracastWindow.isDestroyed()) return;
  const script = slotId
    ? `if (typeof window.__xoneSetSlotHtml === "function") window.__xoneSetSlotHtml(${JSON.stringify(slotId)}, ${encodedHtml}); else if (typeof window.__xoneSetHtml === "function") window.__xoneSetHtml(${encodedHtml});`
    : `if (typeof window.__xoneSetHtml === "function") window.__xoneSetHtml(${encodedHtml});`;
  await miracastWindow.webContents.executeJavaScript(script).catch(() => {});
}
