import type { CSSProperties } from "react";
import { PopupPanel, sidebarRowStyle, useSidebarPopup } from "./SidebarPopup";

interface Props {
  username: string;
  /** Shown under the name; "tg:<id>" placeholders (Telegram sign-ups without a number) are hidden. */
  phoneNumber?: string;
  onOpenSettings: () => void;
  onSwitchUser: () => void;
  onLogout: () => void;
}

const POPUP_WIDTH = 300;

const actionStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  width: "100%",
  textAlign: "left",
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  padding: "10px 16px",
  cursor: "pointer",
  fontSize: 13,
};

function avatar(size: number): CSSProperties {
  return {
    width: size,
    height: size,
    borderRadius: "50%",
    background: "#3C9CE8",
    color: "white",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: Math.round(size * 0.45),
    fontWeight: 700,
    flexShrink: 0,
  };
}

function Action({ label, icon, danger, onClick }: { label: string; icon: string; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{ ...actionStyle, color: danger ? "var(--x-danger)" : actionStyle.color }}
      onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.06)")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
    >
      <span style={{ width: 18, textAlign: "center" }} aria-hidden="true">
        {icon}
      </span>
      {label}
    </button>
  );
}

/** The signed-in user at the bottom of the sidebar; clicking it opens an account popup. */
export default function UserMenu({ username, phoneNumber, onOpenSettings, onSwitchUser, onLogout }: Props) {
  const { anchor, open, toggle, close, buttonRef, popupRef } = useSidebarPopup(POPUP_WIDTH);
  const initial = username.charAt(0).toUpperCase();
  const phone = phoneNumber && !phoneNumber.startsWith("tg:") ? phoneNumber : null;

  const run = (action: () => void) => () => {
    close();
    action();
  };

  return (
    <div style={{ flexShrink: 0, borderTop: "1px solid var(--x-border)", padding: 8 }}>
      <button
        ref={buttonRef}
        onClick={toggle}
        style={{ ...sidebarRowStyle, background: open ? "var(--x-hover-bg)" : "transparent" }}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Account"
      >
        <span style={avatar(22)}>{initial}</span>
        <span style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {username}
        </span>
        <span style={{ fontSize: 10, color: "var(--x-muted)" }}>{open ? "▾" : "▴"}</span>
      </button>

      {anchor && (
        <PopupPanel anchor={anchor} width={POPUP_WIDTH} popupRef={popupRef} label="Account">
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 6, padding: "20px 16px 16px" }}>
            <span style={avatar(64)}>{initial}</span>
            <div style={{ fontSize: 16, fontWeight: 600, marginTop: 4, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              Hi, {username}!
            </div>
            {phone && <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>{phone}</div>}
            <div style={{ fontSize: 11, color: "var(--x-text-2)" }}>Signed in to XMANDE</div>
          </div>
          <div style={{ borderTop: "1px solid var(--x-border-strong)", padding: "4px 0" }}>
            <Action icon="⚙️" label="Settings" onClick={run(onOpenSettings)} />
            <Action icon="🔄" label="Switch user" onClick={run(onSwitchUser)} />
          </div>
          <div style={{ borderTop: "1px solid var(--x-border-strong)", padding: "4px 0" }}>
            <Action icon="⏻" label="Log out" danger onClick={run(onLogout)} />
          </div>
        </PopupPanel>
      )}
    </div>
  );
}
