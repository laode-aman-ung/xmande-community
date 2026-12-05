/**
 * Electron main process. Creates the app window and tray, and spawns the local
 * backends: the installed app runs bundled agent-core and xone_server
 * executables; in development only agent-core is spawned (from source), and
 * xone_server is run separately.
 *
 * The window has no native frame/menu bar at all (`frame: false`) — the
 * renderer draws its own title bar (XMANDE / View / Window + window controls,
 * all in one row). Clicking one of those menu buttons still opens a real
 * native dropdown via `Menu.popup()`, positioned under the button.
 */

import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readFileSync, appendFileSync, statSync } from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromeEval, chromeOpen, chromeSignIn, chromeState, findChromeExecutable } from "./chromeControl";
import {
  type CanvasRect,
  attachDockWindowListeners,
  closeDockedChrome,
  dockStatus,
  evalDockedChrome,
  openDockedChrome,
  setDockVisible,
  syncDockBounds,
} from "./chromeDock";
import {
  discoverMiracastDevices,
  getMiracastStatus,
  startMiracastOutView,
  stopMiracast,
  syncMiracastHtml,
  syncMiracastPage,
  syncMiracastScroll,
} from "./miracast/miracastManager";
import {
  BrowserWindow,
  Menu,
  type MenuItemConstructorOptions,
  Tray,
  app,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";

// Chromium's "Fluent" scrollbars (default on Windows since ~Chromium 121) render
// a native-OS-style scrollbar — including fixed-size arrow buttons — that ignores
// our ::-webkit-scrollbar CSS customization. Must be set before the app is ready.
app.commandLine.appendSwitch("disable-features", "FluentScrollbar,FluentOverlayScrollbar");

// Dev and the installed build share one data folder, so the installed app keeps the
// threads, settings and sign-in already saved while developing.
app.setPath("userData", path.join(app.getPath("appData"), "xone-desktop"));
app.setAppUserModelId("com.xone.desktop"); // Windows needs this for notifications to show

const AGENT_DEV_SERVER_URL = "http://127.0.0.1:5173";
const HIDDEN_ARG = "--hidden"; // passed when Windows starts XMANDE at login
// agent-core can read files and run commands, and any web page can reach
// 127.0.0.1 — so it only accepts requests carrying this per-launch secret, which
// goes to agent-core via its environment and to our own pages via the preload.
const AGENT_TOKEN = crypto.randomBytes(32).toString("hex");
const AGENT_TOKEN_ARG = "--xone-agent-token=";
const AGENT_PORT_ARG = "--xone-agent-port=";
let agentPort = 8765;

function findFreePort(preferred: number): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", () => {
      const ep = net.createServer();
      ep.unref();
      ep.once("error", () => resolve(preferred));
      ep.listen(0, "127.0.0.1", () => {
        const addr = ep.address();
        const port = typeof addr === "object" && addr ? addr.port : preferred;
        ep.close(() => resolve(port));
      });
    });
    srv.listen(preferred, "127.0.0.1", () => {
      srv.close(() => resolve(preferred));
    });
  });
}
const backendProcesses: ChildProcess[] = [];
let mainWindow: BrowserWindow | null = null;
let shareWindow: BrowserWindow | null = null;
let display2Window: BrowserWindow | null = null;
let tray: Tray | null = null;
// Closing the window only hides it to the tray (so alarms, timers and incoming
// messages keep working); the app really exits only via Quit.
let isQuitting = false;

// Google refuses sign-in in browsers that identify as Electron ("This browser or app may
// not be secure"), so the Browser app presents a plain Chrome user agent.
app.userAgentFallback = app.userAgentFallback.replace(/ Electron\/\S+/, "").replace(/ xone-desktop\/\S+/, "");

// Browser-app pages get only this preload (see webviewPreload.ts): it exposes nothing and
// just keeps sign-in forms from popping up the Windows passkey dialog.
const WEBVIEW_PRELOAD = path.join(__dirname, "webviewPreload.js");

app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() === "window") {
    // Pages in the Browser app are arbitrary websites: never give them our app preload
    // (window.xone, incl. the agent-core token) or Node access.
    contents.on("will-attach-webview", (_e, webPreferences) => {
      webPreferences.preload = WEBVIEW_PRELOAD;
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
    });
  }
  if (contents.getType() === "webview") {
    // "Sign in with Google" and similar flows open a popup that must share the
    // page's (per-XMANDE-user) web session, or the sign-in wouldn't carry over.
    contents.setWindowOpenHandler(() => ({
      action: "allow",
      overrideBrowserWindowOptions: {
        width: 520,
        height: 700,
        autoHideMenuBar: true,
        webPreferences: {
          session: contents.session,
          preload: WEBVIEW_PRELOAD,
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
        },
      },
    }));
  }
});

function getAppEdition(): "community" | "pro" {
  if (process.env.VITE_XONE_EDITION === "community") return "community";
  if (process.env.VITE_XONE_EDITION === "pro") return "pro";
  try {
    const raw = readFileSync(path.join(__dirname, "edition.txt"), "utf-8").trim();
    if (raw === "community") return "community";
  } catch {
    // ignore
  }
  return "pro";
}

const APP_EDITION = getAppEdition();
app.setName(APP_EDITION === "community" ? "XMANDE Community" : "XMANDE");
app.setPath(
  "userData",
  path.join(app.getPath("appData"), APP_EDITION === "community" ? "xmande-community" : "xmande-pro"),
);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());
}

function appIconPath(): string {
  const fileName = APP_EDITION === "community" ? "icon-community.png" : "icon.png";
  return app.isPackaged
    ? path.join(process.resourcesPath, fileName)
    : path.join(__dirname, "../build", fileName);
}

function showMainWindow(): void {
  if (!mainWindow) createWindow();
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

const LOGIN_ITEM = { args: [HIDDEN_ARG] };

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(appIconPath()).resize({ width: 16, height: 16 }));
  tray.setToolTip("XMANDE");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open XMANDE", click: showMainWindow },
      { type: "separator" },
      {
        label: "Start at login",
        type: "checkbox",
        // Registering the dev `electron.exe` at login would be meaningless.
        enabled: app.isPackaged,
        checked: app.isPackaged && app.getLoginItemSettings(LOGIN_ITEM).openAtLogin,
        click: (item) => app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: item.checked }),
      },
      { type: "separator" },
      {
        label: "Quit XMANDE",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on("click", showMainWindow);
}

/**
 * Turn "start at login" on the first time an installed copy runs from a given
 * location; the tray toggle owns it after that. Keyed by the executable path so
 * reinstalling elsewhere registers the new location. XONE_DISABLE_LOGIN_ITEM=1
 * skips this (for test runs of a build that isn't the real install).
 */
async function enableLoginItemOnFirstRun(): Promise<void> {
  if (!app.isPackaged || process.env.XONE_DISABLE_LOGIN_ITEM === "1") return;
  const marker = path.join(app.getPath("userData"), "login-item-initialized");
  const registeredFor = await fs.readFile(marker, "utf-8").catch(() => "");
  if (registeredFor.trim() === process.execPath) return;
  app.setLoginItemSettings({ ...LOGIN_ITEM, openAtLogin: true });
  await fs.writeFile(marker, process.execPath);
}

/**
 * Settings for the bundled backends, read from `<userData>/xone.env` (KEY=VALUE
 * lines): the Telegram bot token, Telegram API id/hash, and so on. They live on
 * this machine only — never in the installer. A random JWT secret is generated
 * and saved there the first time, so sign-in tokens aren't signed with a default.
 */
function parseEnvLines(content: string, into: Record<string, string>): void {
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const eq = line.indexOf("=");
    into[line.slice(0, eq).trim()] = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
}

function loadBackendEnv(): Record<string, string> {
  const vars: Record<string, string> = {};
  const file = path.join(app.getPath("userData"), "xone.env");
  const content = existsSync(file) ? readFileSync(file, "utf-8") : "";
  parseEnvLines(content, vars);
  if (!vars.XONE_JWT_SECRET) {
    vars.XONE_JWT_SECRET = crypto.randomBytes(32).toString("hex");
    const sep = content && !content.endsWith("\n") ? "\n" : "";
    appendFileSync(file, `${sep}XONE_JWT_SECRET=${vars.XONE_JWT_SECRET}\n`);
  }
  return vars;
}

function spawnBundledBackend(name: string, env: NodeJS.ProcessEnv): void {
  const logDir = path.join(app.getPath("userData"), "logs");
  mkdirSync(logDir, { recursive: true });
  const log = createWriteStream(path.join(logDir, `${name}.log`), { flags: "a" });
  log.write(`\n--- ${new Date().toISOString()} starting ${name} ---\n`);
  const binName = process.platform === "win32" ? `${name}.exe` : name;
  const exe = path.join(process.resourcesPath, "backend", name, binName);
  const child = spawn(exe, [], {
    cwd: app.getPath("userData"),
    env,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  child.on("error", (err) => log.write(`[xone] could not start ${name}: ${err.message}\n`));
  backendProcesses.push(child);
}

/**
 * The installed app runs its own agent-core and xone_server (bundled executables,
 * data in userData). In development agent-core runs from source via `uv`, and
 * xone_server is started separately.
 */
function spawnBackends(): void {
  // agent-core keeps tasks, expenses and the downloaded speech model here.
  const dataDir = app.getPath("userData");
  if (app.isPackaged) {
    const dbPath = path.join(dataDir, "xone.db").replace(/\\/g, "/");
    const env = {
      ...process.env,
      ...loadBackendEnv(),
      XONE_DATA_DIR: dataDir,
      XONE_DATABASE_URL: `sqlite:///${dbPath}`,
      XONE_AGENT_TOKEN: AGENT_TOKEN,
      XONE_AGENT_PORT: String(agentPort),
      XONE_SERVER_URL: process.env.XONE_SERVER_URL || "https://xone.ladeep.id",
    };
    spawnBundledBackend("xone-agent", env);
    spawnBundledBackend("xone-server", env);
    return;
  }
  try {
    const child = spawn("uv", ["run", "python", "-m", "xone_agent.server"], {
      cwd: path.resolve(__dirname, "../../agent-core"),
      env: { ...process.env, XONE_DATA_DIR: dataDir, XONE_AGENT_TOKEN: AGENT_TOKEN, XONE_AGENT_PORT: String(agentPort) },
      stdio: "inherit",
    });
    child.on("error", (err) => {
      console.warn("[xone] could not spawn agent-core (run it manually):", err.message);
    });
    backendProcesses.push(child);
  } catch (err) {
    console.warn("[xone] could not spawn agent-core (run it manually):", err);
  }
}

function createWindow(): void {
  const startHidden = process.argv.includes(HIDDEN_ARG);
  const win = new BrowserWindow({
    // The size the window restores to; it opens maximized (below).
    width: 1280,
    height: 860,
    title: "XMANDE",
    frame: false,
    show: false,
    icon: appIconPath(),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true, // used by the Browser app
      // Hidden in the tray most of the time: without this Chromium throttles timers
      // to once a minute after a while, and alarms would fire up to a minute late.
      backgroundThrottling: false,
      additionalArguments: [`${AGENT_TOKEN_ARG}${AGENT_TOKEN}`, `${AGENT_PORT_ARG}${agentPort}`],
    },
  });
  mainWindow = win;
  attachDockWindowListeners(win);

  // XMANDE opens full screen (maximized, taskbar still visible). Started hidden at login,
  // it maximizes the first time it's shown from the tray.
  if (startHidden) {
    win.once("show", () => win.maximize());
  } else {
    win.maximize();
    win.show();
  }

  win.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });

  if (!app.isPackaged) {
    void win.loadURL(AGENT_DEV_SERVER_URL);
  } else {
    void win.loadFile(path.join(__dirname, "../dist/index.html"));
  }

  win.webContents.on("context-menu", (_event, params) => {
    const selected = params.selectionText.trim();
    const template: MenuItemConstructorOptions[] = [];

    if (selected) {
      template.push({ label: "Copy", role: "copy" });
      if (params.isEditable) {
        template.push({ label: "Cut", role: "cut" });
      }
      template.push({ type: "separator" });
      template.push({
        label: "Ask XMANDE Assistant",
        click: () => win.webContents.send("text-context-action", { action: "ask", text: selected }),
      });
      template.push({
        label: "Save to Notes",
        click: () => win.webContents.send("text-context-action", { action: "note", text: selected }),
      });
      template.push({
        label: "Add to Tasks",
        click: () => win.webContents.send("text-context-action", { action: "task", text: selected }),
      });
      template.push({
        label: "Search Web",
        click: () => win.webContents.send("text-context-action", { action: "search", text: selected }),
      });
      template.push({
        label: "Print Selection",
        click: () => {
          const escaped = selected.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
          const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;padding:24px;white-space:pre-wrap">${escaped}</body></html>`;
          const printWin = new BrowserWindow({
            show: false,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
          });
          void printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).then(() => {
            printWin.webContents.print({ printBackground: true }, () => {
              if (!printWin.isDestroyed()) printWin.close();
            });
          });
        },
      });
    }

    if (params.isEditable) {
      if (template.length > 0) template.push({ type: "separator" });
      template.push({ label: "Paste", role: "paste" });
    }

    if (params.linkURL) {
      if (template.length > 0) template.push({ type: "separator" });
      if (/^file:\/\//i.test(params.linkURL)) {
        let localPath = params.linkURL;
        try {
          localPath = fileURLToPath(params.linkURL);
        } catch {
          localPath = params.linkURL.replace(/^file:\/\/\/?/i, "");
        }
        template.push({ label: "Copy Link", click: () => clipboard.writeText(localPath) });
        template.push({
          label: "Open Link",
          click: () => {
            try {
              if (statSync(localPath).isDirectory()) {
                void shell.openPath(localPath);
                return;
              }
            } catch {
              // Fall back to revealing/opening the path if stat fails.
            }
            shell.showItemInFolder(localPath);
          },
        });
      } else {
        template.push({ label: "Copy Link", click: () => clipboard.writeText(params.linkURL) });
        template.push({ label: "Open Link", click: () => void shell.openExternal(params.linkURL) });
      }
    }

    if (template.length > 0) {
      template.push({ type: "separator" });
    }
    template.push({ label: "Select All", role: "selectAll" });

    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

ipcMain.handle("select-directory", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle("select-file", async () => {
  const result = await dialog.showOpenDialog({ properties: ["openFile"] });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle("get-home-dir", () => os.homedir());

// --- Fingerprint sign-in: Windows Hello, and this device's key (encrypted by Windows) ---

/** Windows Hello through WinRT's UserConsentVerifier, from Windows PowerShell 5.1. */
function windowsHello(call: "check" | "verify", message = ""): Promise<string> {
  if (process.platform !== "win32") return Promise.resolve("NotSupported");
  const msg = message.replace(/'/g, "''").slice(0, 120);
  const ps = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
function Await($op, $type) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $t.Wait(-1) | Out-Null; $t.Result }
[Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime] | Out-Null
${call === "check"
    ? "Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability])"
    : `Await ([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync('${msg}')) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])`}
`;
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += String(d)));
    child.on("error", () => resolve("Error"));
    child.on("close", () => resolve(out.trim().split(/\r?\n/).pop() || "Error"));
  });
}

ipcMain.handle("hello-available", async () => (await windowsHello("check")) === "Available");
ipcMain.handle("hello-verify", async (_e, message: string) => (await windowsHello("verify", String(message || "Sign in to XMANDE"))) === "Verified");

const deviceKeysFile = () => path.join(app.getPath("userData"), "device-keys.json");

async function readDeviceKeys(): Promise<Record<string, string>> {
  try {
    return JSON.parse(await fs.readFile(deviceKeysFile(), "utf-8")) as Record<string, string>;
  } catch {
    return {};
  }
}

ipcMain.handle("device-key-save", async (_e, phone: string, key: string) => {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows can't protect the key on this account.");
  const all = await readDeviceKeys();
  all[String(phone)] = safeStorage.encryptString(String(key)).toString("base64");
  await fs.writeFile(deviceKeysFile(), JSON.stringify(all), "utf-8");
});

/** The key is handed out only right after Windows Hello said yes. */
ipcMain.handle("device-key-unlock", async (_e, phone: string) => {
  const sealed = (await readDeviceKeys())[String(phone)];
  if (!sealed) return null;
  if ((await windowsHello("verify", "Sign in to XMANDE")) !== "Verified") return null;
  return safeStorage.decryptString(Buffer.from(sealed, "base64"));
});

ipcMain.handle("device-key-has", async (_e, phone: string) => Boolean((await readDeviceKeys())[String(phone)]));

ipcMain.handle("device-key-clear", async (_e, phone: string) => {
  const all = await readDeviceKeys();
  delete all[String(phone)];
  await fs.writeFile(deviceKeysFile(), JSON.stringify(all), "utf-8");
});

ipcMain.handle(
  "select-save-path",
  async (event, payload: { defaultName: string; filters?: { name: string; extensions: string[] }[] }) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { defaultPath: payload.defaultName, filters: payload.filters };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  },
);

ipcMain.handle("open-external", (_event, url: string) => shell.openExternal(url));
ipcMain.handle("open-path", (_event, filePath: string) => shell.openPath(filePath));

// Tahap B: the Assistant's work in the user's real Chrome (dedicated XMANDE profile per user;
// see chromeControl.ts). Only our own window's renderer can call these.
const chromeProfilesRoot = () => path.join(app.getPath("userData"), "chrome-profiles");
ipcMain.handle("chrome-status", (_event, userId: number) => ({
  available: findChromeExecutable() !== null,
  state: chromeState(Number(userId)),
}));
ipcMain.handle("chrome-sign-in", (_event, userId: number) => chromeSignIn(Number(userId), chromeProfilesRoot()));
ipcMain.handle("chrome-open", (_event, userId: number, url: string) =>
  chromeOpen(Number(userId), String(url), chromeProfilesRoot()),
);
ipcMain.handle("chrome-eval", (_event, userId: number, expression: string, userGesture: boolean) =>
  chromeEval(Number(userId), String(expression), Boolean(userGesture)),
);

const chromeDockProfilesRoot = () => path.join(app.getPath("userData"), "chrome-dock-profiles");
ipcMain.handle("chrome-dock-status", (_event, userId: number) => dockStatus(Number(userId)));
ipcMain.handle("chrome-dock-open", (event, userId: number, url: string, rect?: CanvasRect) =>
  openDockedChrome(BrowserWindow.fromWebContents(event.sender), Number(userId), String(url), chromeDockProfilesRoot(), rect),
);
ipcMain.handle("chrome-dock-sync", (event, rect: CanvasRect) => {
  syncDockBounds(BrowserWindow.fromWebContents(event.sender), rect);
});
ipcMain.handle("chrome-dock-visible", (event, userId: number, visible: boolean) =>
  setDockVisible(BrowserWindow.fromWebContents(event.sender), Number(userId), Boolean(visible)),
);
ipcMain.handle("chrome-dock-eval", (_event, userId: number, expression: string) =>
  evalDockedChrome(Number(userId), String(expression)),
);
ipcMain.handle("chrome-dock-close", (_event, userId: number) => closeDockedChrome(Number(userId)));

ipcMain.handle("save-file", async (event, payload: { defaultName: string; dataUrl: string }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const result = win
    ? await dialog.showSaveDialog(win, { defaultPath: payload.defaultName })
    : await dialog.showSaveDialog({ defaultPath: payload.defaultName });
  if (result.canceled || !result.filePath) return null;

  const base64 = payload.dataUrl.split(",")[1] ?? "";
  await fs.writeFile(result.filePath, Buffer.from(base64, "base64"));
  return result.filePath;
});

ipcMain.handle("printers-list", async (event) => {
  const printers = await event.sender.getPrintersAsync();
  return printers.map((p) => ({
    name: p.name,
    displayName: p.displayName,
    isDefault: p.isDefault,
  }));
});

ipcMain.handle(
  "printers-print-html",
  async (_event, payload: { html: string; deviceName?: string }) => {
    const printWin = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    try {
      await printWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(payload.html)}`);
      return await new Promise<{ success: boolean; error?: string }>((resolve) => {
        printWin.webContents.print(
          {
            silent: Boolean(payload.deviceName),
            deviceName: payload.deviceName || undefined,
            printBackground: true,
          },
          (success, failureReason) => {
            resolve({ success, error: success ? undefined : failureReason || "Print cancelled" });
          },
        );
      });
    } finally {
      if (!printWin.isDestroyed()) printWin.close();
    }
  },
);

// --- Custom title bar: window controls + popup menus -----------------

ipcMain.handle("window-minimize", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.minimize();
});

ipcMain.handle("window-toggle-maximize", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});

ipcMain.handle("window-close", (event) => {
  BrowserWindow.fromWebContents(event.sender)?.close();
});

/** The monitor XMANDE's own window isn't on (the projector / second screen), if there is one. */
function secondDisplay(): Electron.Display | null {
  const all = screen.getAllDisplays();
  if (all.length < 2) return null;
  const here = mainWindow && !mainWindow.isDestroyed() ? screen.getDisplayMatching(mainWindow.getBounds()) : screen.getPrimaryDisplay();
  return all.find((d) => d.id !== here.id) ?? null;
}

ipcMain.handle("count-displays", () => screen.getAllDisplays().length);

ipcMain.handle("extend-displays", async () => {
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const child = spawn("DisplaySwitch.exe", ["/extend"], { windowsHide: true, stdio: "ignore" });
      child.on("error", () => resolve());
      child.on("exit", () => resolve());
    });
    if (screen.getAllDisplays().length < 2) {
      await new Promise((r) => setTimeout(r, 600));
    }
  }
  return screen.getAllDisplays().length;
});

ipcMain.handle("open-wireless-display", async () => {
  if (process.platform === "win32") {
    const ps = [
      "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class K { [DllImport(\"user32.dll\")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo); }';",
      "[K]::keybd_event(0x5B,0,0,[UIntPtr]::Zero);",
      "[K]::keybd_event(0x4B,0,0,[UIntPtr]::Zero);",
      "[K]::keybd_event(0x4B,0,2,[UIntPtr]::Zero);",
      "[K]::keybd_event(0x5B,0,2,[UIntPtr]::Zero);",
    ].join(" ");
    const ok = await new Promise<boolean>((resolve) => {
      const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps], {
        windowsHide: true,
        stdio: "ignore",
      });
      child.on("error", () => resolve(false));
      child.on("exit", (code) => resolve(code === 0));
    });
    if (ok) return;
  }
  await shell.openExternal("ms-settings:connecteddevices");
});

ipcMain.handle("html-to-pdf", async (_event, html: string) => {
  const tmpHtml = path.join(os.tmpdir(), `xone-import-${Date.now()}-${Math.random().toString(16).slice(2)}.html`);
  await fs.writeFile(tmpHtml, html, "utf-8");
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 720,
    webPreferences: { sandbox: true },
  });
  try {
    await win.loadFile(tmpHtml);
    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
    });
    return pdfBuffer.toString("base64");
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await fs.unlink(tmpHtml).catch(() => undefined);
  }
});

function activeShareWindows(): BrowserWindow[] {
  const wins: BrowserWindow[] = [];
  if (shareWindow && !shareWindow.isDestroyed()) wins.push(shareWindow);
  if (display2Window && !display2Window.isDestroyed()) wins.push(display2Window);
  return wins;
}

async function execOnShareWindows(script: string): Promise<void> {
  await Promise.all(
    activeShareWindows().map((win) => win.webContents.executeJavaScript(script).catch(() => {})),
  );
}

ipcMain.handle("open-share-window", async (_event, payload: { title: string; html: string; target?: "window" | "display2" }) => {
  const isDisplay2 = payload.target === "display2";
  const sharePath = path.join(os.tmpdir(), isDisplay2 ? "xone-share-display2.html" : "xone-share-view.html");
  await fs.writeFile(sharePath, payload.html, "utf-8");
  const title = `XMANDE Share${isDisplay2 ? " (Display #2)" : ""} — ${payload.title || "App-In"}`;

  let targetWin = isDisplay2 ? display2Window : shareWindow;
  if (targetWin && !targetWin.isDestroyed()) {
    targetWin.setTitle(title);
    await targetWin.loadFile(sharePath);
    targetWin.show();
    targetWin.focus();
  } else {
    targetWin = new BrowserWindow({
      width: 1160,
      height: 780,
      title,
      icon: appIconPath(),
      autoHideMenuBar: true,
      backgroundColor: "#111111",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    if (isDisplay2) {
      display2Window = targetWin;
      targetWin.on("closed", () => {
        display2Window = null;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("share-window-closed", "display2");
        }
      });
    } else {
      shareWindow = targetWin;
      targetWin.on("closed", () => {
        shareWindow = null;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("share-window-closed", "window");
        }
      });
    }
    targetWin.webContents.on("did-navigate-in-page", (_ev, navUrl) => {
      const m = navUrl.match(/#xone-page=(\d+)/);
      if (m && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("share-page-changed", Number(m[1]));
      }
    });
    await targetWin.loadFile(sharePath);
  }
  // Display #2: full screen on the other monitor (a projector or TV on HDMI); otherwise maximize so taskbar & window controls remain visible.
  const other = isDisplay2 ? secondDisplay() : null;
  if (other) {
    if (targetWin.isFullScreen()) targetWin.setFullScreen(false);
    targetWin.setBounds(other.bounds);
    targetWin.setFullScreen(true);
  } else {
    if (targetWin.isFullScreen()) targetWin.setFullScreen(false);
    targetWin.maximize();
  }
  return { windowTitle: title, onDisplay2: Boolean(other) };
});

ipcMain.handle("close-share-window", (_event, target?: "window" | "display2") => {
  if (target === "window") {
    shareWindow?.close();
    return;
  }
  if (target === "display2") {
    display2Window?.close();
    return;
  }
  for (const win of activeShareWindows()) {
    win.close();
  }
});

ipcMain.handle("sync-share-page", async (_event, payload: number | { index: number; slotId?: string }) => {
  const rawIdx = typeof payload === "number" ? payload : payload?.index;
  const slotId = typeof payload === "object" && payload ? payload.slotId : undefined;
  const safeIdx = Math.max(0, Math.floor(Number(rawIdx) || 0));
  const script = slotId
    ? `if (typeof window.__xoneSetSlotPage === "function") window.__xoneSetSlotPage(${JSON.stringify(slotId)}, ${safeIdx}); else if (typeof window.__xoneSetPage === "function") window.__xoneSetPage(${safeIdx});`
    : `if (typeof window.__xoneSetPage === "function") window.__xoneSetPage(${safeIdx});`;
  await execOnShareWindows(script);
  await syncMiracastPage(safeIdx, slotId);
});

ipcMain.handle("sync-share-scroll", async (_event, payload: { rx?: number; ry?: number; slotId?: string }) => {
  const rx = Math.max(0, Math.min(1, Number(payload?.rx) || 0));
  const ry = Math.max(0, Math.min(1, Number(payload?.ry) || 0));
  const slotId = payload?.slotId;
  const script = slotId
    ? `if (typeof window.__xoneSetSlotScroll === "function") window.__xoneSetSlotScroll(${JSON.stringify(slotId)}, ${rx}, ${ry}); else if (typeof window.__xoneSetScroll === "function") window.__xoneSetScroll(${rx}, ${ry});`
    : `if (typeof window.__xoneSetScroll === "function") window.__xoneSetScroll(${rx}, ${ry});`;
  await execOnShareWindows(script);
  await syncMiracastScroll(rx, ry, slotId);
});

ipcMain.handle("sync-share-html", async (_event, payload: string | { html: string; slotId?: string }) => {
  const rawHtml = typeof payload === "string" ? payload : payload?.html;
  const slotId = typeof payload === "object" && payload ? payload.slotId : undefined;
  const encoded = JSON.stringify(String(rawHtml ?? ""));
  const script = slotId
    ? `if (typeof window.__xoneSetSlotHtml === "function") window.__xoneSetSlotHtml(${JSON.stringify(slotId)}, ${encoded}); else if (typeof window.__xoneSetHtml === "function") window.__xoneSetHtml(${encoded});`
    : `if (typeof window.__xoneSetHtml === "function") window.__xoneSetHtml(${encoded});`;
  await execOnShareWindows(script);
  await syncMiracastHtml(encoded, slotId);
});

ipcMain.handle("miracast-discover", (_event, timeoutMs?: number) => discoverMiracastDevices(timeoutMs));
ipcMain.handle("miracast-status", () => getMiracastStatus());
ipcMain.handle("miracast-stop", () => stopMiracast());
ipcMain.handle(
  "miracast-start",
  (_event, payload: { deviceId: string; deviceName: string; title: string; html: string }) =>
    startMiracastOutView({
      ...payload,
      onStopped: (reason?: string) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send("miracast-stopped", reason);
        }
      },
    }),
);

type MenuAction = { action: "open-file"; path: string } | null;

const repoRootDir = path.resolve(__dirname, "..", "..", "..");

function resolveDocPath(relFromRepo: string, packagedName: string): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "docs", packagedName);
  }
  return path.join(repoRootDir, ...relFromRepo.split("/"));
}

function showAboutDialog(win: BrowserWindow): void {
  const edition = APP_EDITION;
  const isCommunity = edition === "community";
  const features = isCommunity
    ? [
        "Edition: Community (Free · Open Source Apache-2.0)",
        `Version: ${app.getVersion()}`,
        "",
        "Included Features:",
        "• AI Workspace, Office, PDF, Whiteboard, OCR & Out-View",
        "• Own API Keys (BYOK) & Local AI (Ollama / LM Studio)",
        "• Email, Telegram & WhatsApp Integrations",
        "",
        "Pro Only (Not included in Community):",
        "• COMMS (Message, Contacts, Call, Meeting)",
        "• Managed AI Gateway & Subscription",
      ]
    : [
        "Edition: Pro (Managed AI & Full COMMS)",
        `Version: ${app.getVersion()}`,
        "",
        "Included Features:",
        "• Full Workspace, Office, PDF, OCR & Out-View",
        "• COMMS (Message, Contacts, Audio/Video Call, Meeting)",
        "• XMANDE Pro Managed AI (Subscription) & Cloud Chat Sync",
      ];

  void dialog.showMessageBox(win, {
    type: "info",
    title: "About XMANDE",
    message: isCommunity ? "XMANDE Community" : "XMANDE Pro",
    detail: [
      ...features,
      "",
      `Electron: ${process.versions.electron} · Chrome: ${process.versions.chrome} · Node.js: ${process.versions.node}`,
    ].join("\n"),
    icon: nativeImage.createFromPath(appIconPath()),
    buttons: ["OK"],
  });
}

function buildMenuTemplate(key: string, win: BrowserWindow, onPick: (action: MenuAction) => void): MenuItemConstructorOptions[] | null {
  if (key === "xone") {
    return [
      { label: "About XMANDE", click: () => showAboutDialog(win) },
      { type: "separator" },
      { role: "quit", label: "Quit XMANDE" },
    ];
  }
  if (key === "view") {
    return [
      { role: "zoomIn", label: "Zoom In" },
      { role: "zoomOut", label: "Zoom Out" },
      { role: "resetZoom", label: "Reset Zoom" },
    ];
  }
  if (key === "window") {
    return [
      { role: "minimize", label: "Minimize" },
      {
        label: "Maximize",
        click: (_item, win) => {
          if (!win) return;
          if (win.isMaximized()) win.unmaximize();
          else win.maximize();
        },
      },
      { role: "close", label: "Close" },
    ];
  }
  if (key === "help") {
    return [
      {
        label: "User Guide",
        click: () => onPick({ action: "open-file", path: resolveDocPath("docs/user-guide.md", "user-guide.md") }),
      },
      {
        label: "Architecture",
        click: () => onPick({ action: "open-file", path: resolveDocPath("docs/architecture.md", "architecture.md") }),
      },
      {
        label: "App Version README",
        click: () => onPick({ action: "open-file", path: resolveDocPath("app-version/README.md", "app-version-README.md") }),
      },
    ];
  }
  return null;
}

ipcMain.handle("show-menu", (event, key: string, x: number, y: number): Promise<MenuAction> => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return Promise.resolve(null);
  let picked: MenuAction = null;
  const template = buildMenuTemplate(key, win, (action) => {
    picked = action;
  });
  if (!template) return Promise.resolve(null);
  return new Promise((resolve) => {
    Menu.buildFromTemplate(template).popup({
      window: win,
      x: Math.round(x),
      y: Math.round(y),
      callback: () => setImmediate(() => resolve(picked)),
    });
  });
});

// --- Files & Folders context menu (Quick Access + This PC tree) ------

interface FileMenuPayload {
  path: string;
  isDir: boolean;
  x: number;
  y: number;
}

ipcMain.handle("show-file-menu", (event, payload: FileMenuPayload) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;

  const notifyRenderer = (action: string) => {
    win.webContents.send("file-context-action", { action, path: payload.path });
  };

  const items: MenuItemConstructorOptions[] = [];

  if (payload.isDir) {
    items.push({ label: "New Thread", click: () => notifyRenderer("new-thread") });
    items.push({ type: "separator" });
  }

  items.push({
    label: payload.isDir ? "Open in File Explorer" : "Open",
    click: () => void shell.openPath(payload.path),
  });
  if (!payload.isDir) {
    items.push({ label: "Reveal in File Explorer", click: () => shell.showItemInFolder(payload.path) });
  }
  items.push({ type: "separator" });

  items.push({
    label: "Copy",
    click: () => clipboard.writeText(path.basename(payload.path)),
  });
  items.push({ label: "Copy Path", click: () => clipboard.writeText(payload.path) });
  items.push({ type: "separator" });

  items.push({
    label: "Delete",
    click: () => {
      const choice = dialog.showMessageBoxSync(win, {
        type: "warning",
        buttons: ["Cancel", "Delete"],
        defaultId: 0,
        cancelId: 0,
        title: "Delete",
        message: `Delete "${path.basename(payload.path)}"?`,
        detail: payload.isDir
          ? "This folder and everything inside it will be permanently deleted. This can't be undone."
          : "This file will be permanently deleted. This can't be undone.",
      });
      if (choice === 1) notifyRenderer("delete");
    },
  });

  Menu.buildFromTemplate(items).popup({ window: win, x: Math.round(payload.x), y: Math.round(payload.y) });
});

// No native application menu — the renderer's own title bar replaces it.
Menu.setApplicationMenu(null);

interface AppUpdateState {
  status: "idle" | "checking" | "available" | "downloading" | "installing" | "error";
  version?: string;
  build?: string;
  url?: string;
  progress?: number;
  error?: string;
}

const UPDATE_MANIFEST_URL =
  process.env.XONE_UPDATE_URL || "https://xone.ladeep.id/downloads/version.json";

let appUpdateState: AppUpdateState = { status: "idle" };

function setAppUpdateState(next: AppUpdateState): AppUpdateState {
  appUpdateState = next;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("app-update-state", next);
  }
  return next;
}

function getLocalBuildInfo(): { version: string; build: string } {
  try {
    const pkgRaw = readFileSync(path.join(__dirname, "..", "package.json"), "utf8");
    const pkg = JSON.parse(pkgRaw) as { version?: string; xoneBuild?: string };
    return {
      version: pkg.version || app.getVersion(),
      build: pkg.xoneBuild || "",
    };
  } catch {
    return { version: app.getVersion(), build: "" };
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  return 0;
}

async function checkForAppUpdate(): Promise<AppUpdateState> {
  if (appUpdateState.status === "downloading" || appUpdateState.status === "installing") {
    return appUpdateState;
  }
  try {
    const res = await fetch(UPDATE_MANIFEST_URL, {
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return appUpdateState;
    const remote = (await res.json()) as {
      version?: string;
      build?: string;
      url?: string;
      linuxAppImageUrl?: string;
      linuxDebUrl?: string;
    };
    const resolvedUrl =
      process.platform === "linux"
        ? (process.env.APPIMAGE ? remote.linuxAppImageUrl : remote.linuxDebUrl) || remote.linuxDebUrl || remote.linuxAppImageUrl
        : remote.url;
    if (!remote.version || !resolvedUrl) return appUpdateState;

    const local = getLocalBuildInfo();
    const cmp = compareSemver(remote.version, local.version);
    const isNewer =
      cmp > 0 || (cmp === 0 && Boolean(remote.build) && Boolean(local.build) && remote.build! > local.build);
    if (isNewer) {
      return setAppUpdateState({
        status: "available",
        version: remote.version,
        build: remote.build,
        url: resolvedUrl,
      });
    }
    return setAppUpdateState({ status: "idle" });
  } catch {
    return appUpdateState;
  }
}

async function installAppUpdate(): Promise<void> {
  const targetUrl = appUpdateState.url;
  const targetVersion = appUpdateState.version;
  const targetBuild = appUpdateState.build;
  if (!targetUrl || appUpdateState.status === "downloading" || appUpdateState.status === "installing") {
    return;
  }
  if (process.platform !== "win32" && (!process.env.APPIMAGE || !targetUrl.endsWith(".AppImage"))) {
    await shell.openExternal(targetUrl);
    return;
  }
  try {
    setAppUpdateState({
      status: "downloading",
      version: targetVersion,
      build: targetBuild,
      url: targetUrl,
      progress: 0,
    });

    const res = await fetch(targetUrl, { cache: "no-store" });
    if (!res.ok || !res.body) {
      throw new Error(`HTTP ${res.status}`);
    }
    const total = Number(res.headers.get("content-length") || 0);
    const appImagePath = process.env.APPIMAGE;
    const installerPath =
      process.platform === "linux" && appImagePath
        ? `${appImagePath}.new`
        : path.join(os.tmpdir(), "XMANDE-Setup-update.exe");
    const out = createWriteStream(installerPath);
    const reader = res.body.getReader();
    let received = 0;
    let lastPct = -1;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        await new Promise<void>((resolve, reject) => {
          out.write(Buffer.from(value), (err) => (err ? reject(err) : resolve()));
        });
        received += value.byteLength;
        if (total > 0) {
          const pct = Math.min(99, Math.floor((received / total) * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            setAppUpdateState({
              status: "downloading",
              version: targetVersion,
              build: targetBuild,
              url: targetUrl,
              progress: pct,
            });
          }
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end((err?: Error | null) => (err ? reject(err) : resolve()));
    });

    setAppUpdateState({
      status: "installing",
      version: targetVersion,
      build: targetBuild,
      url: targetUrl,
      progress: 100,
    });

    if (process.platform === "linux" && appImagePath) {
      await fs.chmod(installerPath, 0o755);
      await fs.rename(installerPath, appImagePath);
      const child = spawn(appImagePath, [], { detached: true, stdio: "ignore" });
      child.unref();
    } else {
      const exePath = app.getPath("exe").replace(/'/g, "''");
      const safeInstaller = installerPath.replace(/'/g, "''");
      const psCmd = `Start-Sleep -Seconds 1; Start-Process -FilePath '${safeInstaller}' -ArgumentList '/S' -Wait; Start-Process -FilePath '${exePath}'`;
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-WindowStyle", "Hidden", "-Command", psCmd],
        { detached: true, stdio: "ignore", windowsHide: true },
      );
      child.unref();
    }

    isQuitting = true;
    setTimeout(() => app.quit(), 300);
  } catch (err) {
    setAppUpdateState({
      status: "error",
      version: targetVersion,
      build: targetBuild,
      url: targetUrl,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

ipcMain.on("get-agent-token", (event) => {
  event.returnValue = AGENT_TOKEN;
});
ipcMain.on("get-agent-port", (event) => {
  event.returnValue = agentPort;
});
ipcMain.handle("app-update-state", () => appUpdateState);
ipcMain.handle("app-update-check", () => checkForAppUpdate());
ipcMain.handle("app-update-install", () => installAppUpdate());

app.whenReady().then(async () => {
  agentPort = await findFreePort(8765);
  void fs.mkdir(path.join(os.homedir(), "XMANDE"), { recursive: true });

  // Screen sharing for Meeting: auto-pick the primary screen, no source
  // picker UI (a picker is a reasonable follow-up, not needed for this pass).
  // `session.defaultSession` is only available once the app is ready.
  const handleDisplayMedia = (_request: unknown, callback: (streams: { video?: Electron.DesktopCapturerSource; audio?: "loopback" }) => void) => {
    desktopCapturer.getSources({ types: ["window", "screen"] }).then((sources) => {
      const shareSource =
        activeShareWindows().length > 0
          ? sources.find((s) => s.name.startsWith("XMANDE Share"))
          : undefined;
      const picked = shareSource ?? sources.find((s) => s.id.startsWith("screen:")) ?? sources[0];
      if (picked) callback({ video: picked, audio: "loopback" });
      else callback({});
    });
  };

  session.defaultSession.setDisplayMediaRequestHandler(handleDisplayMedia);

  spawnBackends();
  createWindow();
  createTray();
  void enableLoginItemOnFirstRun();

  if (app.isPackaged) {
    setTimeout(() => void checkForAppUpdate(), 6000);
    setInterval(() => void checkForAppUpdate(), 6 * 60 * 60 * 1000);
  }

  const notifyDisplaysChanged = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("displays-changed", screen.getAllDisplays().length);
    }
  };
  screen.on("display-added", notifyDisplaysChanged);
  screen.on("display-removed", notifyDisplaysChanged);

  app.on("activate", showMainWindow);
});

// The window only hides (see createWindow), so this fires just if it was really
// destroyed; XMANDE keeps running in the tray until Quit either way.
app.on("window-all-closed", () => {});

app.on("before-quit", () => {
  isQuitting = true;
  void stopMiracast();
  for (const child of backendProcesses) {
    if (process.platform === "win32" && child.pid) {
      // `uv run python ...` spawns a child python.exe; child.kill() alone leaves
      // python.exe orphaned on port 8765 with a stale XONE_AGENT_TOKEN.
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
    } else {
      child.kill();
    }
  }
});
