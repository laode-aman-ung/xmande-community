import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import AgentView from "./agent/AgentView";
import ResizeHandle from "./layout/ResizeHandle";
import AuthGate from "./auth/AuthGate";
import BrowserView from "./browser/BrowserView";
import CalendarView from "./calendar/CalendarView";
import CameraView from "./camera/CameraView";
import ImageView from "./image/ImageView";
import { type AuthSession, type PluginInfo, SERVER_BASE, createTask, listPlugins, pluginUiUrl, setAgentLoginToken } from "./lib/api";
import { setOpenAppTabsSnapshot } from "./lib/appContextBridge";
import { createNote } from "./lib/notesApi";
import { tickClock } from "./lib/clock";
import {
  type ThreadRecord,
  deleteThread,
  listAllThreads,
  listThreads,
  setActiveThreadsUser,
} from "./lib/threads";
import {
  activeThreadStorageKey,
  activeWorkspaceStorageKey,
  defaultWorkspacePathFromHome,
  isDefaultWorkspacePath,
} from "./lib/workspace";
import MarkdownView from "./markdown/MarkdownView";
import NotepadView from "./notepad/NotepadView";
import PDFView from "./pdf/PDFView";
import QRScannerView from "./qrscanner/QRScannerView";
import RecorderView from "./recorder/RecorderView";
import ScannerView from "./scanner/ScannerView";
import SettingsView from "./settings/SettingsView";
import SmartHomeView from "./smarthome/SmartHomeView";
import BriefingCard from "./briefing/BriefingCard";
import EmailView from "./email/EmailView";
import { tickTaskReminders } from "./lib/taskReminders";
import SpreadsheetView from "./spreadsheet/SpreadsheetView";
import TasksView from "./tasks/TasksView";
import TelegramView from "./telegram/TelegramView";
import WhatsAppView from "./whatsapp/WhatsAppView";
import WhiteboardView from "./whiteboard/WhiteboardView";
import TerminalView from "./terminal/TerminalView";
import TitleBar from "./titlebar/TitleBar";
import WorkstationsView from "./workstations/WorkstationsView";
import { type Workspace } from "./workspace/WorkspaceSidebar";
import WorkspaceSidebar from "./workspace/WorkspaceSidebar";
import { setStorageUser } from "./lib/userStorage";
import { IS_PRO_EDITION, PRO_ONLY_TABS } from "./lib/edition";
import { HIDE_SIDEBAR_EVENT, OPEN_APP_FILE_EVENT, OPEN_BROWSER_URL_EVENT } from "./lib/uiEvents";
import WelcomeWindow from "./welcome/WelcomeWindow";
import { firstWelcomeToday, markWelcomedToday, welcomeEnabled } from "./welcome/welcomeSettings";
import { scheduleInbox } from "./lib/schedulesApi";

export type AppTab =
  | "assistant"
  | "terminal"
  | "browser"
  | "markdown"
  | "camera"
  | "qrscanner"
  | "pdf"
  | "image"
  | "calendar"
  | "recorder"
  | "scanner"
  | "notepad"
  | "telegram"
  | "whatsapp"
  | "tasks"
  | "email"
  | "spreadsheet"
  | "workstations"
  | "smarthome"
  | "whiteboard"
  | "plugin"
  | "settings";

export type FileViewerApp = "pdf" | "image" | "notepad" | "markdown" | "spreadsheet";

type Tab = AppTab;

type ChildAppTab = Exclude<Tab, "assistant">;

interface OpenAppInstance {
  id: string;
  app: ChildAppTab;
  filePath?: string | null;
  peer?: string;
  pluginId?: string;
  dirty?: boolean;
}

function TelegramLogo() {
  // Path from Simple Icons (CC0): a disc with the paper plane cut out, laid over a
  // white disc so the plane shows white.
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="#fff" />
      <path
        fill="#26A5E4"
        d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"
      />
    </svg>
  );
}

function WhatsAppLogo() {
  return (
    <svg width="30" height="30" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" fill="#25D366" />
      <path
        fill="#fff"
        d="M12.04 5.5a6.44 6.44 0 0 0-5.53 9.75l-.73 2.68 2.75-.72a6.44 6.44 0 1 0 3.51-11.71zm3.76 9.11c-.16.45-.92.86-1.27.91-.34.05-.77.08-1.24-.07-.29-.09-.66-.22-1.13-.42-1.99-.86-3.29-2.86-3.39-2.99-.1-.13-.81-1.08-.81-2.06 0-.98.51-1.46.69-1.66.18-.2.4-.25.53-.25h.38c.12 0 .29-.05.45.34.16.4.56 1.38.61 1.48.05.1.08.22.02.35-.06.13-.1.22-.2.33-.1.12-.21.26-.3.35-.1.1-.2.21-.09.41.12.2.52.86 1.11 1.39.77.68 1.41.89 1.61.99.2.1.32.08.43-.05.12-.13.5-.58.63-.78.13-.2.27-.17.45-.1.18.07 1.16.55 1.36.65.2.1.33.15.38.23.05.08.05.48-.11.93z"
      />
    </svg>
  );
}

interface AppEntry {
  tab: Tab;
  label: string;
  icon: ReactNode;
  description: string;
}

const DOCK: AppEntry[] = [
  // Personal productivity
  { tab: "tasks", label: "Tasks", icon: "\u{2705}", description: "To-dos with due dates and reminders" },
  { tab: "calendar", label: "Calendar", icon: "\u{1F4C5}", description: "Your schedule and events" },
  // Communication
  { tab: "email", label: "Email", icon: "\u{1F4E7}", description: "Your Gmail or other email account" },
  { tab: "telegram", label: "Telegram", icon: <TelegramLogo />, description: "Your Telegram chats, groups, and channels" },
  { tab: "whatsapp", label: "WhatsApp", icon: <WhatsAppLogo />, description: "Your WhatsApp Business messages (Meta Cloud API)" },
  // Office & documents
  { tab: "notepad", label: "Notepad", icon: "\u{1F4C4}", description: "Text and code editor" },
  { tab: "markdown", label: "Markdown", icon: "\u{1F4DD}", description: "Write and preview Markdown documents" },
  { tab: "pdf", label: "PDF", icon: "\u{1F4D1}", description: "Read and annotate PDF documents" },
  { tab: "spreadsheet", label: "Spreadsheet", icon: "\u{1F4CA}", description: "Tables and formulas; opens Excel and CSV" },
  { tab: "whiteboard", label: "Whiteboard", icon: "\u{1F3A8}", description: "Interactive whiteboard with multi-screen Share" },
  { tab: "scanner", label: "PDF Scanner", icon: "\u{1F9FE}", description: "Scan documents into PDFs" },
  // Photos & capture
  { tab: "image", label: "Image", icon: "\u{1F5BC}", description: "View and edit images" },
  { tab: "camera", label: "Camera", icon: "\u{1F4F7}", description: "Take photos and record videos" },
  { tab: "qrscanner", label: "QR Scanner", icon: "\u{1F4F1}", description: "Scan QR codes with your camera" },
  // Audio
  { tab: "recorder", label: "Voice Recorder", icon: "\u{1F3A4}", description: "Record voice memos" },
  // Tools & utilities
  { tab: "browser", label: "Browser", icon: "\u{1F310}", description: "Browse the web inside XMANDE" },
  { tab: "terminal", label: "Terminal", icon: "\u{1F4BB}", description: "Run commands in the active workspace" },
  { tab: "workstations", label: "Workstations", icon: "\u{1F5A5}\u{FE0F}", description: "Offload heavy tasks to remote PCs/servers via SSH" },
  { tab: "smarthome", label: "Smart Home", icon: "\u{1F3E0}", description: "Control Home Assistant and MQTT smart devices" },
];

const SETTINGS_ENTRY: AppEntry = {
  tab: "settings",
  label: "Settings",
  icon: "\u{2699}\u{FE0F}",
  description: "AI providers and server connections",
};

const SESSION_STORAGE_KEY = "xone.session";
const TASK_REMINDER_POLL_MS = 30000;
const SCHEDULE_INBOX_POLL_MS = 30000;
const SIDEBAR_WIDTH_KEY = "xone.sidebarWidth";
const SIDEBAR_HIDDEN_KEY = "xone.sidebarHidden";
const ASSISTANT_PCT_KEY = "xone.assistantPct";
const MIN_SIDEBAR_WIDTH = 180;
const DEFAULT_SIDEBAR_WIDTH = MIN_SIDEBAR_WIDTH;
const MAX_SIDEBAR_WIDTH = 520;
const DEFAULT_ASSISTANT_PCT = 100 / 3;
const MIN_ASSISTANT_PX = 280;
const MIN_APP_PX = 320;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function loadNumber(key: string, fallback: number): number {
  const saved = Number(localStorage.getItem(key));
  return Number.isFinite(saved) && saved > 0 ? saved : fallback;
}

function loadSession(): AuthSession | null {
  const raw = localStorage.getItem(SESSION_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AuthSession;
  } catch {
    return null;
  }
}

function loadActiveWorkspace(userId: number | null): Workspace | null {
  if (userId === null) return null;
  const raw = localStorage.getItem(activeWorkspaceStorageKey(userId));
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Workspace;
  } catch {
    return null;
  }
}

function initialActiveThread(userId: number | null, workspacePath: string | null): ThreadRecord | null {
  if (userId === null || !workspacePath) return null;
  setActiveThreadsUser(userId);
  const threads = listThreads(workspacePath);
  const savedId = localStorage.getItem(activeThreadStorageKey(userId));
  return threads.find((t) => t.id === savedId) ?? threads[0] ?? null;
}

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(() => {
    const s = loadSession();
    setActiveThreadsUser(s?.userId ?? null);
    return s;
  });
  // Set during render, not in an effect: the apps below fetch from agent-core in their own
  // mount effects, which run before this component's effects would.
  setAgentLoginToken(session?.token ?? null);
  setStorageUser(session?.userId ?? null);
  useEffect(() => {
    if (!session?.token) return;
    void fetch(`${SERVER_BASE}/analytics/event`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ event_name: "app_open" }),
    }).catch(() => {});
  }, [session?.token]);
  const [authGateOpen, setAuthGateOpen] = useState(false);
  const [openTabs, setOpenTabs] = useState<OpenAppInstance[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const tabBarRef = useRef<HTMLDivElement>(null);
  const [tabOverflow, setTabOverflow] = useState<{ canLeft: boolean; canRight: boolean }>({
    canLeft: false,
    canRight: false,
  });
  const [appMinimized, setAppMinimized] = useState(false);
  const [appFullscreen, setAppFullscreen] = useState(false);
  const [gridMode, setGridMode] = useState(false);
  const [gridTabIds, setGridTabIds] = useState<string[]>([]);
  const [hoveredDockIdx, setHoveredDockIdx] = useState<number | null>(null);
  const [dockTooltip, setDockTooltip] = useState<{ label: string; top: number } | null>(null);
  const [activeWorkspace, setActiveWorkspace] = useState<Workspace | null>(() =>
    loadActiveWorkspace(loadSession()?.userId ?? null),
  );
  const [defaultWorkspacePath, setDefaultWorkspacePath] = useState<string | null>(null);
  const [activeThread, setActiveThread] = useState<ThreadRecord | null>(() => {
    const s = loadSession();
    const ws = loadActiveWorkspace(s?.userId ?? null);
    return initialActiveThread(s?.userId ?? null, ws?.path ?? null);
  });
  const [threadsVersion, setThreadsVersion] = useState(0);
  const [sidebarWidth, setSidebarWidth] = useState(() =>
    clamp(loadNumber(SIDEBAR_WIDTH_KEY, DEFAULT_SIDEBAR_WIDTH), MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH),
  );
  const [assistantPct, setAssistantPct] = useState(() => loadNumber(ASSISTANT_PCT_KEY, DEFAULT_ASSISTANT_PCT));

  const syncTabScroll = useCallback(() => {
    const el = tabBarRef.current;
    if (!el) {
      setTabOverflow({ canLeft: false, canRight: false });
      return;
    }
    const canLeft = el.scrollLeft > 2;
    const canRight = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setTabOverflow((prev) =>
      prev.canLeft === canLeft && prev.canRight === canRight ? prev : { canLeft, canRight },
    );
  }, []);

  useEffect(() => {
    const el = tabBarRef.current;
    if (!el) return;
    syncTabScroll();
    const ro = new ResizeObserver(() => syncTabScroll());
    ro.observe(el);
    return () => ro.disconnect();
  }, [syncTabScroll, openTabs.length, appFullscreen, assistantPct]);

  useEffect(() => {
    const el = tabBarRef.current;
    if (!el || !activeTabId) return;
    const activeEl = el.querySelector<HTMLElement>(".xone-tab.active");
    activeEl?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    const t = window.setTimeout(syncTabScroll, 180);
    return () => window.clearTimeout(t);
  }, [activeTabId, openTabs.length, syncTabScroll]);
  const [plugins, setPlugins] = useState<PluginInfo[]>([]);
  const rowRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const cwd = activeWorkspace?.path ?? defaultWorkspacePath;
    let cancelled = false;
    const load = () => {
      listPlugins(cwd)
        .then((list) => {
          if (!cancelled) setPlugins(list);
        })
        .catch(() => {});
    };
    load();
    window.addEventListener("xone:plugins-changed", load);
    return () => {
      cancelled = true;
      window.removeEventListener("xone:plugins-changed", load);
    };
  }, [activeWorkspace?.path, defaultWorkspacePath]);

  useEffect(() => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, String(Math.round(sidebarWidth)));
  }, [sidebarWidth]);

  // The left sidebar can be hidden from the title bar (or Ctrl+B, as in VS Code); it stays
  // mounted while hidden so its scroll positions and open folders come back as they were.
  const [sidebarHidden, setSidebarHidden] = useState(() => localStorage.getItem(SIDEBAR_HIDDEN_KEY) === "1");
  useEffect(() => {
    localStorage.setItem(SIDEBAR_HIDDEN_KEY, sidebarHidden ? "1" : "0");
  }, [sidebarHidden]);
  // Share View (Markdown, PDF, Slides) asks for the whole window: hide the sidebar (Ctrl+B brings it back).
  useEffect(() => {
    const hide = () => setSidebarHidden(true);
    window.addEventListener(HIDE_SIDEBAR_EVENT, hide);
    return () => window.removeEventListener(HIDE_SIDEBAR_EVENT, hide);
  }, []);
  const [authDocPath, setAuthDocPath] = useState<string | null>(null);
  const authScreenVisibleRef = useRef(false);
  authScreenVisibleRef.current = !session || authGateOpen;

  useEffect(() => {
    const onOpenBrowser = () => openAppTab("browser");
    const onOpenAppFile = (event: Event) => {
      const filePath = (event as CustomEvent<{ path?: string }>).detail?.path;
      if (!filePath) return;
      const ext = filePath.split(".").pop()?.toLowerCase() ?? "";
      if (["ppt", "doc", "xls"].includes(ext)) {
        void window.xone.openPath(filePath);
        return;
      }
      if (authScreenVisibleRef.current) {
        setAuthDocPath(filePath);
        return;
      }
      openFile(filePath);
    };
    window.addEventListener(OPEN_BROWSER_URL_EVENT, onOpenBrowser);
    window.addEventListener(OPEN_APP_FILE_EVENT, onOpenAppFile);
    return () => {
      window.removeEventListener(OPEN_BROWSER_URL_EVENT, onOpenBrowser);
      window.removeEventListener(OPEN_APP_FILE_EVENT, onOpenAppFile);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarHidden((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    localStorage.setItem(ASSISTANT_PCT_KEY, assistantPct.toFixed(2));
  }, [assistantPct]);

  useEffect(() => {
    return window.xone.onTextContextAction(({ action, text }) => {
      if (action === "ask") {
        window.dispatchEvent(new CustomEvent("xone-assistant-prefill", { detail: text }));
      } else if (action === "note") {
        void createNote({ title: "Clipped from XMANDE", text }).catch(() => {});
      } else if (action === "task") {
        void createTask(text.slice(0, 120), null, text.length > 120 ? text : "").catch(() => {});
      } else if (action === "search") {
        void window.xone.openExternal(`https://www.google.com/search?q=${encodeURIComponent(text)}`);
      }
    });
  }, []);

  function dragSidebar(clientX: number) {
    const left = rowRef.current?.getBoundingClientRect().left ?? 0;
    setSidebarWidth(clamp(clientX - left, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH));
  }

  // The Assistant's share is a percentage of main's content box, so it keeps its
  // proportion when the window or the sidebar is resized.
  function dragSplit(clientX: number) {
    const el = mainRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const contentLeft = rect.left + parseFloat(style.paddingLeft);
    const contentWidth = rect.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (contentWidth <= MIN_ASSISTANT_PX + MIN_APP_PX) return;
    const px = clamp(clientX - contentLeft, MIN_ASSISTANT_PX, contentWidth - MIN_APP_PX);
    setAssistantPct((px / contentWidth) * 100);
  }

  // Keep per-user thread storage synchronized whenever the logged-in account changes.
  setActiveThreadsUser(session?.userId ?? null);

  useEffect(() => {
    window.xone.getHomeDir().then((home) => {
      setDefaultWorkspacePath(defaultWorkspacePathFromHome(home));
    });
  }, []);

  useEffect(() => {
    const userId = session?.userId ?? null;
    setActiveThreadsUser(userId);
    if (userId === null) {
      setActiveWorkspace(null);
      setActiveThread(null);
      setThreadsVersion((v) => v + 1);
      return;
    }
    const ws = loadActiveWorkspace(userId);
    const normalizedWs = ws && defaultWorkspacePath && isDefaultWorkspacePath(ws.path, defaultWorkspacePath) ? null : ws;
    setActiveWorkspace(normalizedWs);
    const targetPath = normalizedWs?.path ?? defaultWorkspacePath;
    setActiveThread(initialActiveThread(userId, targetPath));
    setThreadsVersion((v) => v + 1);
  }, [session?.userId, defaultWorkspacePath]);

  useEffect(() => {
    if (session) localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  }, [session]);

  useEffect(() => {
    const onProfileUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ displayName?: string }>).detail;
      const nextName = detail?.displayName?.trim();
      if (!nextName) return;
      setSession((prev) => (prev && prev.username !== nextName ? { ...prev, username: nextName } : prev));
    };
    window.addEventListener("xone-profile-updated", onProfileUpdated);
    return () => window.removeEventListener("xone-profile-updated", onProfileUpdated);
  }, []);

  useEffect(() => {
    if (!session) return;
    const key = activeWorkspaceStorageKey(session.userId);
    if (activeWorkspace) localStorage.setItem(key, JSON.stringify(activeWorkspace));
    else localStorage.removeItem(key);
  }, [activeWorkspace, session]);

  useEffect(() => {
    if (!session) return;
    const key = activeThreadStorageKey(session.userId);
    if (activeThread) localStorage.setItem(key, activeThread.id);
    else localStorage.removeItem(key);
  }, [activeThread, session]);

  // Task reminders live here (not in the Tasks app) so they fire whichever app is open.
  const sessionUserId = session?.userId ?? null;
  useEffect(() => {
    if (sessionUserId === null) return;
    void tickTaskReminders();
    const id = setInterval(() => void tickTaskReminders(), TASK_REMINDER_POLL_MS);
    return () => clearInterval(id);
  }, [sessionUserId]);

  const [briefingOpen, setBriefingOpen] = useState(false);

  // The Welcome window: once per launch, when the user first moves, clicks, touches or types.
  // The first launch of the day gets today's spoken briefing; later ones a short welcome back.
  const [welcome, setWelcome] = useState<"first" | "again" | null>(null);
  const welcomedUserRef = useRef<number | null>(null);
  useEffect(() => {
    if (sessionUserId === null || welcomedUserRef.current === sessionUserId || !welcomeEnabled()) return;
    const userId = sessionUserId;
    const events = ["pointermove", "pointerdown", "keydown", "touchstart"] as const;
    const start = () => {
      if (welcomedUserRef.current === userId) return;
      welcomedUserRef.current = userId;
      events.forEach((e) => window.removeEventListener(e, start));
      const first = firstWelcomeToday(userId);
      markWelcomedToday(userId);
      setWelcome(first ? "first" : "again");
    };
    events.forEach((e) => window.addEventListener(e, start, { passive: true }));
    return () => events.forEach((e) => window.removeEventListener(e, start));
  }, [sessionUserId]);

  // Reports from scheduled tasks arrive as notifications, whichever app is open.
  useEffect(() => {
    if (sessionUserId === null) return;
    const seenKey = `xone.scheduleInboxSeen.u${sessionUserId}`;
    if (!localStorage.getItem(seenKey)) localStorage.setItem(seenKey, String(Date.now() / 1000));
    const poll = () => {
      const since = Number(localStorage.getItem(seenKey)) || 0;
      scheduleInbox(since)
        .then((items) => {
          if (!Array.isArray(items) || items.length === 0) return;
          localStorage.setItem(seenKey, String(Math.max(...items.map((i) => i.at))));
          for (const item of items) {
            const note = new Notification(`XMANDE · ${item.name}`, { body: item.text.slice(0, 240) });
            note.onclick = () => {
              window.focus();
              openAppTab("tasks");
            };
          }
        })
        .catch(() => undefined);
    };
    poll();
    const id = setInterval(poll, SCHEDULE_INBOX_POLL_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionUserId]);

  useEffect(() => {
    // The Welcome window now opens the day; the briefing card stays one click away in the title bar.
    setBriefingOpen(false);
    setOpenTabs([]);
    setActiveTabId(null);
    setAppMinimized(false);
    setAppFullscreen(false);
    setGridMode(false);
    setGridTabIds([]);
  }, [sessionUserId]);

  // Mounted once regardless of which tab is active, so alarms/timers set via
  // the Assistant (or the Clock app) fire even when Clock isn't on screen.
  useEffect(() => {
    const id = setInterval(tickClock, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    setOpenAppTabsSnapshot(
      openTabs.map((inst) => {
        const meta = resolveTabMeta(inst);
        const fileLabel = inst.filePath ? inst.filePath.split(/[/\\]/).pop() : null;
        return {
          tab_id: inst.id,
          app: inst.app,
          label: fileLabel ?? (typeof meta?.label === "string" ? meta.label : inst.app),
          active: inst.id === activeTabId,
          file_path: inst.filePath ?? null,
        };
      }),
    );
  }, [openTabs, activeTabId]);

  if (!session || authGateOpen) {
    return (
      <div style={{ display: "flex", flexDirection: "column", height: "100vh", position: "relative" }}>
        <TitleBar />
        <div className="xone-app" style={{ flex: 1, minHeight: 0 }}>
          <AuthGate
            onAuthenticated={(s) => {
              setSession(s);
              setAuthGateOpen(false);
            }}
            onCancel={session ? () => setAuthGateOpen(false) : undefined}
          />
        </div>
        {authDocPath && (
          <div
            style={{
              position: "fixed",
              inset: "34px 0 0 0",
              zIndex: 80,
              background: "var(--x-bg, #111)",
              display: "flex",
              flexDirection: "column",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "8px 14px",
                borderBottom: "1px solid var(--x-border)",
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 600 }}>{authDocPath.split(/[\\/]/).pop()}</span>
              <button onClick={() => setAuthDocPath(null)}>Close</button>
            </div>
            <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: 16 }}>
              <MarkdownView tabId="help-doc" initialPath={authDocPath} onFilePathChange={() => {}} />
            </div>
          </div>
        )}
      </div>
    );
  }

  function resolveTabMeta(inst: OpenAppInstance): AppEntry | undefined {
    if (inst.app === "settings") return SETTINGS_ENTRY;
    if (inst.app === "plugin" && inst.pluginId) {
      const p = plugins.find((x) => x.id === inst.pluginId);
      if (p) {
        return {
          tab: "plugin",
          label: p.ui_panel?.title || p.name,
          icon: p.ui_panel?.icon || "\u{1F9E9}",
          description: p.description || p.name,
        };
      }
    }
    return DOCK.find((d) => d.tab === inst.app);
  }

  function openAppTab(
    targetApp: Tab,
    opts?: { newTab?: boolean; filePath?: string | null; peer?: string; pluginId?: string },
  ) {
    if (!IS_PRO_EDITION && PRO_ONLY_TABS.has(targetApp)) {
      return;
    }
    if (targetApp === "assistant") {
      setAppMinimized(true);
      setAppFullscreen(false);
      return;
    }
    setAppMinimized(false);
    if (!opts?.newTab) {
      const existing = openTabs.find((t) => {
        if (t.app !== targetApp) return false;
        if (opts?.filePath !== undefined) return t.filePath === opts.filePath;
        if (opts?.peer !== undefined) return t.peer === opts.peer;
        if (opts?.pluginId !== undefined) return t.pluginId === opts.pluginId;
        return true;
      });
      if (existing) {
        setActiveTabId(existing.id);
        return;
      }
    }
    const next: OpenAppInstance = {
      id: `${targetApp}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      app: targetApp,
      filePath: opts?.filePath,
      peer: opts?.peer,
      pluginId: opts?.pluginId,
    };
    setOpenTabs((prev) => [...prev, next]);
    setActiveTabId(next.id);
    if (gridMode) {
      setGridTabIds((prev) => {
        if (prev.includes(next.id)) return prev;
        return [...prev, next.id].slice(-4);
      });
    }
  }

  function updateAppTab(id: string, patch: Partial<Pick<OpenAppInstance, "filePath" | "dirty">>) {
    setOpenTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }

  function closeAppTab(id: string) {
    const closing = openTabs.find((t) => t.id === id);
    if (closing?.dirty) {
      const label = closing.filePath ? closing.filePath.split(/[/\\]/).pop() : closing.app;
      if (!window.confirm(`Discard unsaved changes in "${label}"?`)) return;
    }
    setGridTabIds((prev) => prev.filter((gid) => gid !== id));
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id);
      if (activeTabId === id) {
        const fallback = next[Math.min(idx, next.length - 1)] ?? null;
        setActiveTabId(fallback?.id ?? null);
        if (!fallback) {
          setAppFullscreen(false);
          setAppMinimized(false);
          setGridMode(false);
        }
      }
      return next;
    });
  }

  /** The app window's own ✕: closes every app tab (each tab's ✕ closes just that tab). */
  function closeAllAppTabs() {
    setOpenTabs([]);
    setActiveTabId(null);
    setGridTabIds([]);
    setAppFullscreen(false);
    setAppMinimized(false);
    setGridMode(false);
  }

  function toggleGridMode() {
    setGridMode((prev) => {
      const next = !prev;
      if (next) {
        setGridTabIds((cur) => {
          const valid = cur.filter((id) => openTabs.some((t) => t.id === id));
          const seed = valid.length > 0 ? [...valid] : [];
          if (activeTabId && !seed.includes(activeTabId)) seed.unshift(activeTabId);
          for (const t of openTabs) {
            if (seed.length >= 4) break;
            if (!seed.includes(t.id)) seed.push(t.id);
          }
          return seed.slice(0, 4);
        });
      }
      return next;
    });
  }

  function selectTab(id: string) {
    setActiveTabId(id);
    setAppMinimized(false);
    if (gridMode) {
      setGridTabIds((prev) => {
        const valid = prev.filter((gid) => openTabs.some((t) => t.id === gid));
        if (valid.includes(id)) return valid;
        return [...valid, id].slice(-4);
      });
    }
  }

  function openFile(path: string) {
    const ext = path.split(".").pop()?.toLowerCase() ?? "";
    if (ext === "pdf" || ext === "docx" || ext === "pptx") {
      openAppTab("pdf", { filePath: path });
    } else if (ext === "xlsx" || ext === "xlsm" || ext === "csv" || ext === "tsv") {
      openAppTab("spreadsheet", { filePath: path });
    } else if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"].includes(ext)) {
      openAppTab("image", { filePath: path });
    } else if (ext === "md" || ext === "markdown") {
      openAppTab("markdown", { filePath: path });
    } else {
      openAppTab("notepad", { filePath: path });
    }
  }

  function openApp(app: AppTab, peer?: string) {
    openAppTab(app, peer ? { peer } : undefined);
  }

  function openFileIn(app: FileViewerApp, path: string) {
    openAppTab(app, { filePath: path });
  }

  const activeInstance = openTabs.find((t) => t.id === activeTabId) ?? null;
  const isAppShowing = activeInstance !== null && !appMinimized;
  const tab: Tab = isAppShowing ? activeInstance.app : "assistant";
  const activeEntry = activeInstance ? resolveTabMeta(activeInstance) : undefined;

  function handleThreadChange(thread: ThreadRecord) {
    setActiveThread(thread);
    setThreadsVersion((v) => v + 1);
  }

  function handleSelectWorkspace(workspace: Workspace | null) {
    if (workspace && isDefaultWorkspacePath(workspace.path, defaultWorkspacePath)) {
      setActiveWorkspace(null);
      const threads = defaultWorkspacePath ? listThreads(defaultWorkspacePath) : [];
      setActiveThread(threads[0] ?? null);
      return;
    }
    setActiveWorkspace(workspace);
    const targetPath = workspace?.path ?? defaultWorkspacePath;
    const threads = targetPath ? listThreads(targetPath) : [];
    setActiveThread(threads[0] ?? null);
  }

  function handleSelectThread(thread: ThreadRecord) {
    setActiveThread(thread);
  }

  function handleRenameThread(thread: ThreadRecord) {
    setActiveThread((prev) => (prev?.id === thread.id ? thread : prev));
    setThreadsVersion((v) => v + 1);
  }

  function handleDeleteThread(id: string) {
    deleteThread(id);
    setThreadsVersion((v) => v + 1);
    setActiveThread((prev) => {
      if (prev?.id !== id) return prev;
      const remaining = listAllThreads();
      return remaining[0] ?? null;
    });
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh", fontFamily: "var(--x-font-sans)" }}>
      {welcome && session && (
        <WelcomeWindow mode={welcome} fallbackName={session.username} onClose={() => setWelcome(null)} onOpenApp={(app) => openAppTab(app)} />
      )}
      <TitleBar
        briefingOpen={briefingOpen}
        onToggleBriefing={() => setBriefingOpen((v) => !v)}
        keepEnabled
        sidebarHidden={sidebarHidden}
        onToggleSidebar={() => setSidebarHidden((v) => !v)}
        hasOpenApps={openTabs.length > 0}
        appPanelShown={isAppShowing}
        onToggleAppPanel={() => {
          if (openTabs.length === 0) return;
          if (isAppShowing) {
            setAppMinimized(true);
            setAppFullscreen(false);
          } else {
            setAppMinimized(false);
          }
        }}
      />
      <div ref={rowRef} style={{ flex: 1, display: "flex", overflow: "hidden", position: "relative" }}>
        <div style={{ display: sidebarHidden ? "none" : "contents" }}>
        <WorkspaceSidebar
          key={session.userId}
          userId={session.userId}
          width={sidebarWidth}
          defaultWorkspacePath={defaultWorkspacePath}
          activeThreadId={activeThread?.id ?? null}
          onSelectWorkspace={setActiveWorkspace}
          onSelectThread={handleSelectThread}
          onNewThread={handleThreadChange}
          onRenameThread={handleRenameThread}
          onDeleteThread={handleDeleteThread}
          onOpenFile={openFile}
          threadsVersion={threadsVersion}
          username={session.username}
          phoneNumber={session.phoneNumber}
          onOpenSettings={() => openAppTab("settings")}
          onOpenApp={(app) => openAppTab(app)}
          onSwitchUser={() => setAuthGateOpen(true)}
          onLogout={() => setSession(null)}
        />
        </div>
        {!sidebarHidden && (
          <ResizeHandle
            straddle
            title="Drag to resize the sidebar (double-click to reset)"
            onDrag={dragSidebar}
            onReset={() => setSidebarWidth(DEFAULT_SIDEBAR_WIDTH)}
          />
        )}

        <main ref={mainRef} style={{ flex: 1, minWidth: 0, overflow: "hidden", display: "flex", position: "relative" }}>
          {/* The Assistant is always mounted: full width initially, split beside an open app, hidden when app is fullscreen. */}
          <div
            style={{
              flex: isAppShowing ? `0 0 ${assistantPct}%` : "1 1 0",
              minWidth: MIN_ASSISTANT_PX,
              minHeight: 0,
              display: isAppShowing && appFullscreen ? "none" : "flex",
              flexDirection: "column",
              overflow: "auto",
              padding: 16,
            }}
          >
            {briefingOpen && (
              <BriefingCard userId={session.userId} onClose={() => setBriefingOpen(false)} onOpenApp={(app) => openAppTab(app)} />
            )}
            <AgentView
              session={session}
              thread={activeThread}
              activeWorkspacePath={activeWorkspace?.path ?? null}
              defaultWorkspacePath={defaultWorkspacePath}
              onSelectWorkspace={handleSelectWorkspace}
              onThreadChange={handleThreadChange}
              onOpenApp={openApp}
              onOpenFileIn={openFileIn}
            />
          </div>
          {isAppShowing && !appFullscreen && (
            <ResizeHandle
              straddle
              title="Drag to resize the Assistant and app (double-click to reset)"
              onDrag={dragSplit}
              onReset={() => setAssistantPct(DEFAULT_ASSISTANT_PCT)}
            />
          )}
          {openTabs.length > 0 && (
            <section
              className="xone-window"
              style={{
                flex: "1 1 0",
                minWidth: MIN_APP_PX,
                display: isAppShowing ? undefined : "none",
                borderLeft: appFullscreen ? "none" : "1px solid var(--x-border)",
              }}
            >
              {/* No window header: the tabs and the window buttons share one row. */}
              <div className="xone-tab-row">
              {(tabOverflow.canLeft || tabOverflow.canRight) && (
                <button
                  type="button"
                  className="xone-window-action"
                  style={{ width: 24, height: 24, fontSize: 14, opacity: tabOverflow.canLeft ? 1 : 0.35 }}
                  disabled={!tabOverflow.canLeft}
                  onClick={() => tabBarRef.current?.scrollBy({ left: -180, behavior: "smooth" })}
                  title="Scroll tabs left"
                  aria-label="Scroll tabs left"
                >
                  ‹
                </button>
              )}
              <div
                ref={tabBarRef}
                className="xone-tab-bar xone-hidden-scrollbar"
                onScroll={syncTabScroll}
                onWheel={(e) => {
                  if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) {
                    e.currentTarget.scrollLeft += e.deltaY;
                  }
                }}
              >
                {openTabs.map((inst) => {
                  const meta = resolveTabMeta(inst);
                  const sameCount = openTabs.filter((x) => x.app === inst.app).length;
                  const sameIdx = openTabs.filter((x) => x.app === inst.app).findIndex((x) => x.id === inst.id) + 1;
                  const fileLabel = inst.filePath ? inst.filePath.split(/[/\\]/).pop() : null;
                  const label = fileLabel
                    ? fileLabel
                    : inst.peer
                      ? `${meta?.label ?? inst.app}: ${inst.peer}`
                      : sameCount > 1
                        ? `${meta?.label ?? inst.app} #${sameIdx}`
                        : meta?.label ?? inst.app;
                  return (
                    <div
                      key={inst.id}
                      onClick={() => selectTab(inst.id)}
                      className={`xone-tab${inst.id === activeTabId ? " active" : ""}`}
                      title={inst.filePath || label}
                    >
                      <span>{meta?.icon}</span>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                        {inst.dirty ? "• " : ""}
                        {label}
                      </span>
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          closeAppTab(inst.id);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.stopPropagation();
                            closeAppTab(inst.id);
                          }
                        }}
                        style={{ opacity: 0.65, fontSize: 11, marginLeft: 2 }}
                        title="Close tab"
                      >
                        ✕
                      </span>
                    </div>
                  );
                })}
                {activeInstance && (
                  <button
                    className="xone-window-action"
                    style={{ width: 26, height: 26, fontSize: 15 }}
                    onClick={() => openAppTab(activeInstance.app, { newTab: true })}
                    title={`New ${activeEntry?.label ?? activeInstance.app} tab`}
                    aria-label="New tab"
                  >
                    +
                  </button>
                )}
              </div>
              {(tabOverflow.canLeft || tabOverflow.canRight) && (
                <button
                  type="button"
                  className="xone-window-action"
                  style={{ width: 24, height: 24, fontSize: 14, opacity: tabOverflow.canRight ? 1 : 0.35 }}
                  disabled={!tabOverflow.canRight}
                  onClick={() => tabBarRef.current?.scrollBy({ left: 180, behavior: "smooth" })}
                  title="Scroll tabs right"
                  aria-label="Scroll tabs right"
                >
                  ›
                </button>
              )}
              {activeEntry && activeInstance && (
                  <div className="xone-tab-actions">
                  <button
                    onClick={toggleGridMode}
                    title={gridMode ? "Single View (1 tab)" : "Grid View (maksimal 4 App)"}
                    aria-label="Toggle Grid View"
                    className={`xone-window-action${gridMode ? " active" : ""}`}
                  >
                    {"⊞"}
                  </button>
                  <button
                    onClick={() => setAppFullscreen((f) => !f)}
                    title={appFullscreen ? "Exit FullScreen (kembali ke tampilan split)" : "FullScreen"}
                    aria-label={appFullscreen ? "Exit FullScreen" : "FullScreen"}
                    className="xone-window-action"
                  >
                    {appFullscreen ? "❐" : "⛶"}
                  </button>
                  <button
                    onClick={closeAllAppTabs}
                    title={openTabs.length > 1 ? `Close all ${openTabs.length} tabs` : `Close ${activeEntry.label}`}
                    aria-label="Close all tabs"
                    className="xone-window-close"
                  >
                    {"✕"}
                  </button>
                </div>
              )}
              </div>
              <div
                className="xone-window-body xone-app"
                style={
                  gridMode
                    ? (() => {
                        const visibleCount = Math.min(4, Math.max(1, gridTabIds.filter((id) => openTabs.some((t) => t.id === id)).length));
                        return {
                          display: "grid",
                          gridTemplateColumns: visibleCount === 1 ? "1fr" : "1fr 1fr",
                          gridTemplateRows: visibleCount > 2 ? "1fr 1fr" : "1fr",
                          gap: 10,
                          overflow: "hidden",
                        };
                      })()
                    : undefined
                }
              >
                {openTabs.map((inst) => {
                  const visibleInGrid = gridMode && gridTabIds.slice(0, 4).includes(inst.id);
                  const isActive = !appMinimized && (gridMode ? visibleInGrid : inst.id === activeTabId);
                  const meta = resolveTabMeta(inst);
                  const fileLabel = inst.filePath ? inst.filePath.split(/[/\\]/).pop() : null;
                  const cellTitle = fileLabel || (inst.peer ? `${meta?.label ?? inst.app}: ${inst.peer}` : meta?.label ?? inst.app);
                  return (
                    <div
                      key={inst.id}
                      onClick={gridMode ? () => setActiveTabId(inst.id) : undefined}
                      className={gridMode ? `xone-grid-cell${inst.id === activeTabId ? " focused" : ""}` : undefined}
                      style={{
                        display: isActive ? "flex" : "none",
                        flexDirection: "column",
                        height: "100%",
                      }}
                    >
                      {gridMode && (
                        <div className="xone-grid-cell-bar">
                          <span>{meta?.icon}</span>
                          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {cellTitle}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveTabId(inst.id);
                              setGridMode(false);
                            }}
                            style={{ padding: "2px 6px", fontSize: 11 }}
                            title="Focus single view"
                          >
                            Focus
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              closeAppTab(inst.id);
                            }}
                            style={{ padding: "2px 6px", fontSize: 11 }}
                            title="Close"
                          >
                            ✕
                          </button>
                        </div>
                      )}
                      <div style={{ flex: 1, minHeight: 0, overflow: "auto", padding: gridMode ? 12 : 0 }}>
                      {inst.app === "terminal" && <TerminalView cwd={activeWorkspace?.path ?? defaultWorkspacePath} />}
                      {inst.app === "workstations" && <WorkstationsView />}
                      {inst.app === "smarthome" && <SmartHomeView />}
                      {inst.app === "whiteboard" && (
                        <WhiteboardView
                          tabId={inst.id}
                          initialPath={inst.filePath ?? null}
                          onFilePathChange={(p) => updateAppTab(inst.id, { filePath: p })}
                        />
                      )}
                      {inst.app === "browser" && <BrowserView userId={session.userId} />}
                      {inst.app === "markdown" && (
                        <MarkdownView
                          tabId={inst.id}
                          initialPath={inst.filePath ?? null}
                          onFilePathChange={(p) => updateAppTab(inst.id, { filePath: p })}
                        />
                      )}
                      {inst.app === "pdf" && (
                        <PDFView
                          tabId={inst.id}
                          initialPath={inst.filePath ?? null}
                          isActive={isActive}
                          onFilePathChange={(p) => updateAppTab(inst.id, { filePath: p })}
                        />
                      )}
                      {inst.app === "image" && (
                        <ImageView
                          tabId={inst.id}
                          initialPath={inst.filePath ?? null}
                          onFilePathChange={(p) => updateAppTab(inst.id, { filePath: p })}
                        />
                      )}
                      {inst.app === "camera" && <CameraView />}
                      {inst.app === "qrscanner" && <QRScannerView />}
                      {inst.app === "calendar" && <CalendarView />}
                      {inst.app === "recorder" && <RecorderView />}
                      {inst.app === "scanner" && <ScannerView />}
                      {inst.app === "notepad" && (
                        <NotepadView
                          tabId={inst.id}
                          initialPath={inst.filePath ?? null}
                          isActive={isActive}
                          onNewTab={() => openAppTab("notepad", { newTab: true })}
                          onFilePathChange={(p) => updateAppTab(inst.id, { filePath: p })}
                          onDirtyChange={(dirty) => updateAppTab(inst.id, { dirty })}
                        />
                      )}
                      {inst.app === "telegram" && (
                        <TelegramView userId={session.userId} accountPhone={session.phoneNumber} />
                      )}
                      {inst.app === "whatsapp" && <WhatsAppView userId={session.userId} />}
                      {inst.app === "tasks" && <TasksView userId={session.userId} />}
                      {inst.app === "email" && <EmailView userId={session.userId} />}
                      {inst.app === "spreadsheet" && (
                        <SpreadsheetView
                          tabId={inst.id}
                          initialPath={inst.filePath ?? null}
                          onFilePathChange={(p) => updateAppTab(inst.id, { filePath: p })}
                        />
                      )}
                      {inst.app === "settings" && <SettingsView />}
                      {inst.app === "plugin" && (() => {
                        const plugin = plugins.find((p) => p.id === inst.pluginId);
                        const url = plugin ? pluginUiUrl(plugin, activeWorkspace?.path ?? defaultWorkspacePath) : null;
                        if (!plugin || !plugin.enabled || !url) {
                          return (
                            <div style={{ padding: 24, color: "var(--x-text-3)", fontSize: 13 }}>
                              Plugin UI is unavailable or disabled.
                            </div>
                          );
                        }
                        return (
                          <iframe
                            src={url}
                            title={plugin.ui_panel?.title || plugin.name}
                            sandbox="allow-scripts allow-forms allow-same-origin"
                            style={{ width: "100%", height: "100%", border: "none", background: "transparent" }}
                          />
                        );
                      })()}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </main>

        <nav
          className="xone-hidden-scrollbar"
          onMouseLeave={() => {
            setHoveredDockIdx(null);
            setDockTooltip(null);
          }}
          style={{
            width: 82,
            flexShrink: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 8,
            padding: "16px 10px 16px 18px",
            overflowY: "auto",
            background: "var(--x-dock)",
            backdropFilter: "blur(20px)",
            borderLeft: "1px solid var(--x-border)",
          }}
        >
          {[
            ...DOCK.filter((d) => {
              if (!IS_PRO_EDITION && PRO_ONLY_TABS.has(d.tab)) {
                return false;
              }
              if (d.tab === "whatsapp") {
                const wa = plugins.find((p) => p.id === "builtin-whatsapp");
                return wa ? wa.enabled : true;
              }
              return true;
            }).map((d) => ({ ...d, pluginId: undefined as string | undefined })),
            ...plugins
              .filter((p) => p.enabled && p.ui_panel)
              .map((p) => ({
                tab: "plugin" as Tab,
                label: p.ui_panel!.title || p.name,
                icon: p.ui_panel!.icon || "\u{1F9E9}",
                description: p.description || p.name,
                pluginId: p.id,
              })),
          ].map((d, idx) => {
            const dist = hoveredDockIdx === null ? 99 : Math.abs(hoveredDockIdx - idx);
            const scale = dist === 0 ? 1.42 : dist === 1 ? 1.22 : dist === 2 ? 1.08 : 1;
            const shiftX = dist === 0 ? -8 : dist === 1 ? -4 : dist === 2 ? -1 : 0;
            const isHovered = dist === 0;
            const isTabActive = d.pluginId
              ? isAppShowing && activeInstance?.app === "plugin" && activeInstance.pluginId === d.pluginId
              : tab === d.tab;
            const updateTooltip = (el: HTMLButtonElement) => {
              const rect = el.getBoundingClientRect();
              setHoveredDockIdx(idx);
              setDockTooltip({ label: d.label, top: rect.top + rect.height / 2 });
            };
            return (
              <button
                key={d.pluginId ? `plugin:${d.pluginId}` : d.tab}
                onClick={() => (d.pluginId ? openAppTab("plugin", { pluginId: d.pluginId }) : openAppTab(d.tab))}
                onMouseEnter={(e) => updateTooltip(e.currentTarget)}
                onFocus={(e) => updateTooltip(e.currentTarget)}
                onBlur={() => {
                  setHoveredDockIdx(null);
                  setDockTooltip(null);
                }}
                aria-label={d.label}
                style={{
                  position: "relative",
                  width: 48,
                  height: 48,
                  flexShrink: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 12,
                  border: "none",
                  background: isTabActive ? "var(--x-selected-bg)" : isHovered ? "var(--x-hover-bg)" : "transparent",
                  color: "var(--x-text)",
                  cursor: "pointer",
                  fontSize: 24,
                  transform: `translateX(${shiftX}px) scale(${scale})`,
                  transformOrigin: "right center",
                  transition: "transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.15s, box-shadow 0.15s",
                  boxShadow: isHovered ? "var(--x-shadow-pop)" : "none",
                  zIndex: dist === 0 ? 3 : dist === 1 ? 2 : 1,
                }}
              >
                {isTabActive && (
                  <span
                    style={{
                      position: "absolute",
                      right: -6,
                      top: "50%",
                      transform: "translateY(-50%)",
                      width: 4,
                      height: 20,
                      borderRadius: 2,
                      background: "var(--x-accent)",
                    }}
                  />
                )}
                {d.icon}
              </button>
            );
          })}
        </nav>
        {dockTooltip && (
          <div
            style={{
              position: "fixed",
              right: 92,
              top: dockTooltip.top,
              transform: "translateY(-50%)",
              padding: "5px 10px",
              borderRadius: 7,
              background: "var(--x-l3)",
              color: "var(--x-text)",
              border: "1px solid var(--x-border-strong)",
              boxShadow: "var(--x-shadow-pop)",
              fontSize: 12,
              fontWeight: 500,
              whiteSpace: "nowrap",
              pointerEvents: "none",
              zIndex: 100,
            }}
          >
            {dockTooltip.label}
          </div>
        )}
      </div>
    </div>
  );
}
