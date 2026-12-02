/**
 * Floating popups opened from the bottom of the left sidebar (Connectors, Actuators,
 * the account menu): anchored just above their button, kept inside the window, and
 * closed by a click outside, Escape or a window resize.
 */
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";

export const sidebarRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  width: "100%",
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  padding: "6px 4px",
  borderRadius: 6,
  cursor: "pointer",
  fontSize: 13,
};

export interface PopupAnchor {
  left: number;
  bottom: number;
}

export function useSidebarPopup(width: number) {
  const [anchor, setAnchor] = useState<PopupAnchor | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const open = anchor !== null;

  function toggle() {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect || open) return setAnchor(null);
    setAnchor({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), bottom: window.innerHeight - rect.top + 6 });
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (popupRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setAnchor(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setAnchor(null);
    const onResize = () => setAnchor(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return { anchor, open, toggle, close: () => setAnchor(null), buttonRef, popupRef };
}

export function PopupPanel({
  anchor,
  width,
  popupRef,
  label,
  children,
}: {
  anchor: PopupAnchor;
  width: number;
  popupRef: RefObject<HTMLDivElement>;
  label: string;
  children: ReactNode;
}) {
  return (
    <div
      ref={popupRef}
      role="dialog"
      aria-label={label}
      style={{
        position: "fixed",
        left: anchor.left,
        bottom: anchor.bottom,
        width,
        maxHeight: "calc(100vh - 80px)",
        overflowY: "auto",
        background: "var(--x-l3)",
        border: "1px solid var(--x-border-strong)",
        borderRadius: 14,
        boxShadow: "var(--x-shadow-pop)",
        zIndex: 1000,
        color: "var(--x-text)",
      }}
    >
      {children}
    </div>
  );
}

/** The row in the sidebar that opens a popup: icon, label, and an optional count badge. */
export function SidebarPopupButton({
  icon,
  label,
  count,
  open,
  onClick,
  buttonRef,
  title,
}: {
  icon: ReactNode;
  label: string;
  count?: number | null;
  open: boolean;
  onClick: () => void;
  buttonRef: RefObject<HTMLButtonElement>;
  title: string;
}) {
  return (
    <button
      ref={buttonRef}
      onClick={onClick}
      title={title}
      aria-haspopup="dialog"
      aria-expanded={open}
      style={{ ...sidebarRowStyle, background: open ? "var(--x-hover-bg)" : "transparent" }}
      onMouseEnter={(e) => !open && (e.currentTarget.style.background = "rgba(255,255,255,0.04)")}
      onMouseLeave={(e) => !open && (e.currentTarget.style.background = "transparent")}
    >
      <span style={{ width: 22, display: "flex", justifyContent: "center", flexShrink: 0, color: "var(--x-text)" }}>{icon}</span>
      <span style={{ flex: 1, textAlign: "left" }}>{label}</span>
      {count !== undefined && count !== null && (
        <span
          style={{
            minWidth: 18,
            padding: "0 5px",
            borderRadius: 9,
            fontSize: 11,
            lineHeight: "18px",
            textAlign: "center",
            background: count > 0 ? "rgba(129,201,149,0.18)" : "rgba(255,255,255,0.08)",
            color: count > 0 ? "var(--x-success)" : "var(--x-text-2)",
          }}
        >
          {count}
        </span>
      )}
    </button>
  );
}

export function PopupHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div style={{ padding: "14px 16px 10px", borderBottom: "1px solid var(--x-border-strong)" }}>
      <div style={{ fontSize: 15, fontWeight: 600 }}>{title}</div>
      <div style={{ fontSize: 12, color: "var(--x-text-2)", marginTop: 2, lineHeight: 1.4 }}>{subtitle}</div>
    </div>
  );
}

export type RowState = "connected" | "off" | "checking" | "unavailable" | "planned";

const STATE_LABEL: Record<RowState, { text: string; color: string }> = {
  connected: { text: "Connected", color: "var(--x-success)" },
  off: { text: "Not connected", color: "var(--x-text-2)" },
  checking: { text: "Checking…", color: "var(--x-text-2)" },
  unavailable: { text: "Unavailable", color: "var(--x-danger)" },
  planned: { text: "Coming soon", color: "var(--x-info)" },
};

/** One item in a Connectors/Actuators popup. */
export function PopupRow({
  icon,
  name,
  detail,
  state,
  stateText,
  action,
}: {
  icon: ReactNode;
  name: string;
  detail: string;
  state: RowState;
  stateText?: string;
  action?: { label: string; run: () => void };
}) {
  const status = STATE_LABEL[state];
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 16px", opacity: state === "planned" ? 0.75 : 1 }}>
      <span style={{ width: 22, textAlign: "center", fontSize: 16, flexShrink: 0 }} aria-hidden="true">
        {icon}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13 }}>{name}</div>
        <div style={{ fontSize: 11, color: "var(--x-text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={detail}>
          {detail}
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 3, flexShrink: 0 }}>
        <span style={{ fontSize: 11, color: status.color }}>{stateText ?? status.text}</span>
        {action && (
          <button
            type="button"
            onClick={action.run}
            style={{ background: "transparent", border: "1px solid var(--x-border-strong)", color: "var(--x-info)", borderRadius: 6, fontSize: 11, padding: "2px 8px", cursor: "pointer" }}
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  );
}

export function PopupSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={{ borderTop: "1px solid var(--x-border-strong)", padding: "4px 0 6px" }}>
      <div style={{ fontSize: 11, letterSpacing: 0.8, color: "var(--x-text-2)", textTransform: "uppercase", padding: "8px 16px 2px" }}>{title}</div>
      {children}
    </div>
  );
}
