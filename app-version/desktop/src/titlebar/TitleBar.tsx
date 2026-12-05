import { type CSSProperties, type MouseEvent, useEffect, useState } from "react";
import { OPEN_APP_FILE_EVENT } from "../lib/uiEvents";
import type { AppUpdateState } from "../types/xone-bridge";
import KeepPopup from "./KeepPopup";

const BAR_HEIGHT = 32;

const dragStyle: CSSProperties = { WebkitAppRegion: "drag" } as CSSProperties;
const noDragStyle: CSSProperties = { WebkitAppRegion: "no-drag" } as CSSProperties;

const menuButtonStyle: CSSProperties = {
  ...noDragStyle,
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  fontSize: 13,
  padding: "0 10px",
  height: "100%",
  cursor: "default",
};

const winButtonStyle: CSSProperties = {
  ...noDragStyle,
  background: "transparent",
  border: "none",
  color: "var(--x-muted)",
  width: 46,
  height: "100%",
  cursor: "default",
  fontSize: 13,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

async function openMenu(key: string, e: MouseEvent<HTMLButtonElement>) {
  const rect = e.currentTarget.getBoundingClientRect();
  const res = await window.xone.showMenu(key, rect.left, rect.bottom);
  if (res?.action === "open-file" && res.path) {
    window.dispatchEvent(new CustomEvent(OPEN_APP_FILE_EVENT, { detail: { path: res.path } }));
  }
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatNow(now: Date): string {
  const day = DAYS[now.getDay()];
  const dd = String(now.getDate()).padStart(2, "0");
  const mon = MONTHS[now.getMonth()];
  const yyyy = now.getFullYear();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${day}, ${dd} ${mon} ${yyyy} ${hh}:${mm}`;
}

function BellIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.73 21a2 2 0 0 1-3.46 0" />
    </svg>
  );
}

/** A panel with its left column, filled when the sidebar is showing (as in VS Code). */
function SidebarIcon({ shown }: { shown: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      {shown && <rect x="3" y="4" width="6" height="16" rx="1" fill="currentColor" stroke="none" opacity="0.55" />}
    </svg>
  );
}

/** A panel with its right column, filled when the App-in pane is showing. */
function AppPanelIcon({ shown }: { shown: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
      {shown && <rect x="15" y="4" width="6" height="16" rx="1" fill="currentColor" stroke="none" opacity="0.55" />}
    </svg>
  );
}

/** Notes lightbulb icon. */
function NotesIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 18h6" />
      <path d="M10 22h4" />
      <path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.2 1 2.3h6c0-1.1.4-1.8 1-2.3A7 7 0 0 0 12 2z" />
    </svg>
  );
}

function ThemeIcon({ theme }: { theme: "dark" | "light" }) {
  if (theme === "dark") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
    </svg>
  );
}

const THEME_STORAGE_KEY = "xone.theme";

interface TitleBarProps {
  briefingOpen?: boolean;
  onToggleBriefing?: () => void;
  /** Show the Keep notes button (signed in only: notes belong to the XMANDE user). */
  keepEnabled?: boolean;
  /** Left-sidebar toggle; omitted where there is no sidebar (sign-in screen). */
  sidebarHidden?: boolean;
  onToggleSidebar?: () => void;
  /** Right App-in panel toggle; omitted on sign-in screen. */
  hasOpenApps?: boolean;
  appPanelShown?: boolean;
  onToggleAppPanel?: () => void;
}

export default function TitleBar({
  briefingOpen,
  onToggleBriefing,
  keepEnabled,
  sidebarHidden,
  onToggleSidebar,
  hasOpenApps,
  appPanelShown,
  onToggleAppPanel,
}: TitleBarProps) {
  const [now, setNow] = useState(() => new Date());
  const [keepAnchor, setKeepAnchor] = useState<number | null>(null);
  const [updateState, setUpdateState] = useState<AppUpdateState>({ status: "idle" });

  useEffect(() => {
    void window.xone.getUpdateState().then(setUpdateState).catch(() => {});
    return window.xone.onUpdateState(setUpdateState);
  }, []);
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark",
  );
  const keepOpen = keepAnchor !== null;

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  }, [theme]);

  function toggleTheme() {
    setTheme((t) => (t === "dark" ? "light" : "dark"));
  }

  function toggleKeep(e: MouseEvent<HTMLButtonElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    setKeepAnchor((open) => (open === null ? Math.max(8, window.innerWidth - rect.right) : null));
  }

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  return (
    <div
      style={{
        ...dragStyle,
        height: BAR_HEIGHT,
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        background: "var(--x-surface-2)",
        borderBottom: "1px solid var(--x-border)",
        userSelect: "none",
      }}
    >
      <div style={{ ...noDragStyle, display: "flex", height: "100%" }}>
        {onToggleSidebar && (
          <button
            style={{ ...winButtonStyle, width: 38, cursor: "pointer", color: sidebarHidden ? "var(--x-muted)" : "var(--x-text)" }}
            onClick={onToggleSidebar}
            onMouseEnter={(e) => (e.currentTarget.style.background = "var(--x-hover-bg)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            title={sidebarHidden ? "Show sidebar (Ctrl+B)" : "Hide sidebar (Ctrl+B)"}
            aria-label={sidebarHidden ? "Show sidebar" : "Hide sidebar"}
            aria-pressed={!sidebarHidden}
          >
            <SidebarIcon shown={!sidebarHidden} />
          </button>
        )}
        <button style={menuButtonStyle} onClick={(e) => openMenu("xone", e)}>
          XMANDE
        </button>
        <button style={menuButtonStyle} onClick={(e) => openMenu("view", e)}>
          View
        </button>
        <button style={menuButtonStyle} onClick={(e) => void openMenu("window", e)}>
          Window
        </button>
        <button style={menuButtonStyle} onClick={(e) => void openMenu("help", e)}>
          Help
        </button>
      </div>

      <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <span style={{ color: "var(--x-text)", fontSize: 12, fontWeight: 500, fontVariantNumeric: "tabular-nums" }}>{formatNow(now)}</span>
      </div>

      <div style={{ ...noDragStyle, display: "flex", height: "100%", alignItems: "center" }}>
        {updateState.status !== "idle" && updateState.status !== "checking" && (
          <button
            type="button"
            disabled={updateState.status === "downloading" || updateState.status === "installing"}
            onClick={() => void window.xone.installUpdate()}
            style={{
              ...noDragStyle,
              marginRight: 6,
              padding: "3px 10px",
              borderRadius: 999,
              border: `1px solid ${updateState.status === "error" ? "var(--x-danger)" : "var(--x-accent)"}`,
              background:
                updateState.status === "error"
                  ? "rgba(233,84,32,0.14)"
                  : "rgba(37,99,235,0.16)",
              color: updateState.status === "error" ? "var(--x-danger)" : "var(--x-text)",
              fontSize: 11,
              fontWeight: 600,
              cursor:
                updateState.status === "downloading" || updateState.status === "installing"
                  ? "default"
                  : "pointer",
              whiteSpace: "nowrap",
            }}
            title={
              updateState.status === "error"
                ? `Update failed (${updateState.error ?? "error"}). Click to retry.`
                : `Download and install XMANDE v${updateState.version ?? ""}`
            }
          >
            {updateState.status === "available" && `Update v${updateState.version ?? ""}`}
            {updateState.status === "downloading" && `Updating ${updateState.progress ?? 0}%`}
            {updateState.status === "installing" && "Restarting…"}
            {updateState.status === "error" && "Update failed · Retry"}
          </button>
        )}
        <button
          style={{
            ...winButtonStyle,
            width: 38,
            color: "var(--x-text)",
            cursor: "pointer",
          }}
          onClick={toggleTheme}
          onMouseEnter={(e) => (e.currentTarget.style.background = "var(--x-hover-bg)")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          title={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
          aria-label={theme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
        >
          <ThemeIcon theme={theme} />
        </button>
        {keepEnabled && (
          <button
            data-keep-toggle
            style={{
              ...winButtonStyle,
              width: 38,
              color: keepOpen ? "var(--x-warn)" : "var(--x-text)",
              background: keepOpen ? "rgba(251,188,4,0.14)" : "transparent",
              cursor: "pointer",
            }}
            onClick={toggleKeep}
            onMouseEnter={(e) => {
              if (!keepOpen) e.currentTarget.style.background = "var(--x-hover-bg)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = keepOpen ? "rgba(251,188,4,0.14)" : "transparent";
            }}
            title={keepOpen ? "Hide Notes" : "Notes"}
            aria-label="Notes"
            aria-expanded={keepOpen}
          >
            <NotesIcon />
          </button>
        )}
        {onToggleBriefing && (
          <button
            style={{
              ...winButtonStyle,
              width: 38,
              color: briefingOpen ? "var(--x-danger)" : "var(--x-text)",
              background: briefingOpen ? "rgba(233,84,32,0.14)" : "transparent",
              cursor: "pointer",
            }}
            onClick={onToggleBriefing}
            onMouseEnter={(e) => {
              if (!briefingOpen) e.currentTarget.style.background = "rgba(255,255,255,0.08)";
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.background = briefingOpen ? "rgba(233,84,32,0.14)" : "transparent";
            }}
            title={briefingOpen ? "Hide daily briefing" : "Show daily briefing (weather, tasks, calendar)"}
            aria-label={briefingOpen ? "Hide daily briefing" : "Show daily briefing"}
            aria-pressed={briefingOpen}
          >
            <BellIcon />
          </button>
        )}
        {onToggleAppPanel && (
          <button
            style={{
              ...winButtonStyle,
              width: 38,
              cursor: hasOpenApps ? "pointer" : "default",
              color: appPanelShown ? "var(--x-text)" : "var(--x-muted)",
              opacity: hasOpenApps ? 1 : 0.35,
            }}
            disabled={!hasOpenApps}
            onClick={onToggleAppPanel}
            onMouseEnter={(e) => {
              if (hasOpenApps) e.currentTarget.style.background = "var(--x-hover-bg)";
            }}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            title={
              !hasOpenApps
                ? "No open App-in"
                : appPanelShown
                  ? "Hide App-in panel"
                  : "Show App-in panel"
            }
            aria-label={appPanelShown ? "Hide App-in panel" : "Show App-in panel"}
            aria-pressed={Boolean(appPanelShown)}
          >
            <AppPanelIcon shown={Boolean(appPanelShown)} />
          </button>
        )}
        <button
          style={winButtonStyle}
          onClick={() => void window.xone.minimizeWindow()}
          title="Minimize"
        >
          &#x2212;
        </button>
        <button
          style={winButtonStyle}
          onClick={() => void window.xone.toggleMaximizeWindow()}
          title="Maximize"
        >
          &#x25A1;
        </button>
        <button
          style={{ ...winButtonStyle, fontSize: 15 }}
          onClick={() => void window.xone.closeWindow()}
          onMouseEnter={(e) => (e.currentTarget.style.background = "#e81123")}
          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          title="Close"
        >
          &#x2715;
        </button>
      </div>
      {keepEnabled && keepAnchor !== null && <KeepPopup anchorRight={keepAnchor} onClose={() => setKeepAnchor(null)} />}
    </div>
  );
}
