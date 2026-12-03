/**
 * Connectors: what XMANDE is linked to outside itself — accounts, services and AI models —
 * gathered in one place with live status. Each row's button opens the app or setting where
 * that link is managed; connecting still happens there.
 */
import { useCallback, useEffect, useState } from "react";
import {
  type McpServerInfo,
  listEmailAccounts,
  listGoogleAccounts,
  listMcpServers,
  telegramStatus,
  whatsappStatus,
} from "../lib/api";
import { PopupHeader, PopupPanel, PopupRow, PopupSection, type RowState, SidebarPopupButton, useSidebarPopup } from "./SidebarPopup";

const WIDTH = 340;

export type ConnectorApp = "email" | "telegram" | "whatsapp" | "browser" | "settings" | "smarthome" | "scanner" | "workstations";

interface Status {
  state: RowState;
  detail?: string;
}

const CHECKING: Status = { state: "checking" };

// The same one-click connectors Settings offers (see SettingsView's QUICK_CONNECTORS) —
// listed here by their default id so each shows its own status instead of one lumped row.
const MCP_CATALOG: { id: string; icon: string; label: string }[] = [
  { id: "filesystem", icon: "📁", label: "Filesystem" },
  { id: "fetch", icon: "🌐", label: "Fetch (Web)" },
  { id: "github", icon: "🐙", label: "GitHub" },
  { id: "sqlite", icon: "🗄", label: "SQLite" },
  { id: "remote-mcp", icon: "☁️", label: "Remote server" },
  { id: "rclone", icon: "🪣", label: "Cloud storage (rclone)" },
];

function PlugIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 2v6" />
      <path d="M15 2v6" />
      <path d="M6 8h12v3a6 6 0 0 1-12 0z" />
      <path d="M12 17v5" />
    </svg>
  );
}

async function check<T>(probe: () => Promise<T>, toStatus: (v: T) => Status): Promise<Status> {
  try {
    return toStatus(await probe());
  } catch {
    return { state: "unavailable", detail: "Couldn't check" };
  }
}

export default function ConnectorsMenu({ userId, onOpenApp }: { userId: number; onOpenApp: (app: ConnectorApp) => void }) {
  const popup = useSidebarPopup(WIDTH);
  const [email, setEmail] = useState<Status>(CHECKING);
  const [drive, setDrive] = useState<Status>(CHECKING);
  const [telegram, setTelegram] = useState<Status>(CHECKING);
  const [whatsapp, setWhatsapp] = useState<Status>(CHECKING);
  const [chrome, setChrome] = useState<Status>(CHECKING);
  const [mcpServers, setMcpServers] = useState<McpServerInfo[] | null>(null);

  const refresh = useCallback(() => {
    void check(listEmailAccounts, ({ accounts }) =>
      accounts.length === 0
        ? { state: "off" }
        : { state: "connected", detail: accounts.length === 1 ? accounts[0].address : `${accounts.length} accounts` },
    ).then(setEmail);
    void check(listGoogleAccounts, (accounts) =>
      accounts.length === 0
        ? { state: "off", detail: "Sign in with Google in Email to enable" }
        : { state: "connected", detail: accounts.length === 1 ? accounts[0].email : `${accounts.length} accounts` },
    ).then(setDrive);
    void check(telegramStatus, (s) =>
      s.logged_in ? { state: "connected" } : s.configured ? { state: "off" } : { state: "unavailable", detail: "Not set up in this build" },
    ).then(setTelegram);
    void check(whatsappStatus, (s) =>
      s.configured ? { state: "connected", detail: s.display_phone_number || "Connected" } : { state: "off" },
    ).then(setWhatsapp);
    void check(
      () => window.xone.chrome.status(userId),
      (s) =>
        !s.available
          ? { state: "unavailable", detail: "Chrome or Edge isn't installed" }
          : { state: "connected", detail: "Separate XMANDE profile — for Google sign-in" },
    ).then(setChrome);
    void listMcpServers()
      .then(setMcpServers)
      .catch(() => setMcpServers([]));
  }, [userId]);

  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (popup.open) refresh();
  }, [popup.open, refresh]);

  const open = (app: ConnectorApp) => () => {
    popup.close();
    onOpenApp(app);
  };
  const connectedMcpList = (mcpServers ?? []).filter((s) => s.status === "connected");
  const connected = [email, telegram, whatsapp].filter((s) => s.state === "connected").length + connectedMcpList.length;

  return (
    <>
      <SidebarPopupButton
        icon={<PlugIcon />}
        label="Connectors"
        count={connected}
        open={popup.open}
        onClick={popup.toggle}
        buttonRef={popup.buttonRef}
        title="Accounts and services XMANDE is connected to"
      />
      {popup.anchor && (
        <PopupPanel anchor={popup.anchor} width={WIDTH} popupRef={popup.popupRef} label="Connectors">
          <PopupHeader title="Connectors" subtitle="What XMANDE can reach for you. Connections are kept per XMANDE account." />
          <PopupSection title="Accounts">
            <PopupRow
              icon="✉️"
              name="Email"
              detail={email.detail || "Gmail, Yahoo, iCloud or any IMAP/SMTP mailbox"}
              state={email.state}
              action={{ label: email.state === "connected" ? "Manage" : "Connect", run: open("email") }}
            />
            <PopupRow
              icon="📁"
              name="Google Drive"
              detail={drive.detail || "Read Docs, Sheets, Slides and PDFs via Google OAuth"}
              state={drive.state}
              action={{ label: drive.state === "connected" ? "Manage" : "Connect", run: open("email") }}
            />
            <PopupRow
              icon="✈️"
              name="Telegram"
              detail={telegram.detail ?? "Your Telegram account"}
              state={telegram.state}
              action={{ label: telegram.state === "connected" ? "Open" : "Connect", run: open("telegram") }}
            />
            <PopupRow
              icon="💬"
              name="WhatsApp"
              detail={whatsapp.detail ?? "Your WhatsApp Business account (Meta Cloud API)"}
              state={whatsapp.state}
              action={{ label: whatsapp.state === "connected" ? "Open" : "Connect", run: open("whatsapp") }}
            />
            <PopupRow
              icon="🌐"
              name="Google Chrome"
              detail={chrome.detail ?? "Separate XMANDE profile — for Google sign-in"}
              state={chrome.state}
              stateText={chrome.state === "connected" ? "Available" : undefined}
              action={{ label: "Open", run: open("browser") }}
            />
          </PopupSection>
          <PopupSection title="MCP servers">
            {mcpServers === null ? (
              <PopupRow icon="🧩" name="MCP servers" detail="Checking configured servers…" state="checking" />
            ) : (
              <>
                {connectedMcpList.length === 0 ? (
                  <div style={{ padding: "4px 16px 8px", fontSize: 12, color: "var(--x-text-2)" }}>
                    No MCP servers connected.
                  </div>
                ) : (
                  connectedMcpList.map((s) => {
                    const icon = MCP_CATALOG.find((preset) => preset.id === s.id)?.icon ?? "🧩";
                    const detail = s.transport === "http" ? s.url : `${s.command} ${s.args.join(" ")}`.trim();
                    return (
                      <PopupRow
                        key={s.id}
                        icon={icon}
                        name={s.name}
                        detail={detail}
                        state="connected"
                        stateText={`${s.tools.length} tool${s.tools.length === 1 ? "" : "s"}`}
                        action={{ label: "Manage", run: open("settings") }}
                      />
                    );
                  })
                )}
                <div style={{ padding: "4px 16px 6px", display: "flex", justifyContent: "flex-end" }}>
                  <button
                    type="button"
                    onClick={open("settings")}
                    style={{
                      background: "transparent",
                      border: "1px solid var(--x-border-strong)",
                      color: "var(--x-info)",
                      borderRadius: 6,
                      fontSize: 11,
                      padding: "3px 10px",
                      cursor: "pointer",
                    }}
                  >
                    + Add / Manage MCP servers
                  </button>
                </div>
              </>
            )}
          </PopupSection>
        </PopupPanel>
      )}
    </>
  );
}
