import { useCallback, useEffect, useRef, useState } from "react";
import { androidPhones } from "../lib/androidApi";
import {
  type MobileInboxItem,
  type MobilePairingInfo,
  type MobilePairingMode,
  deleteMobileInboxItem,
  getMobilePairingStatus,
  listMobileInbox,
  pairAdbMobile,
  startMobilePairing,
  stopMobilePairing,
} from "../lib/api";

interface Props {
  mode: MobilePairingMode;
  onReceive: (item: MobileInboxItem) => void;
  iconOnly?: boolean;
}

export function ActuatorBoltIcon({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
    </svg>
  );
}

export function usePhoneCompanionInbox(
  mode: MobilePairingMode,
  onReceive: (item: MobileInboxItem) => void,
): { active: boolean; connected: boolean; receivedCount: number; deviceName: string | null } {
  const [active, setActive] = useState(false);
  const [connected, setConnected] = useState(false);
  const [receivedCount, setReceivedCount] = useState(0);
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const onReceiveRef = useRef(onReceive);
  onReceiveRef.current = onReceive;

  useEffect(() => {
    let cancelled = false;
    async function poll() {
      try {
        const [stRes, phonesRes] = await Promise.allSettled([
          getMobilePairingStatus(),
          androidPhones(),
        ]);
        if (cancelled) return;
        const st = stRes.status === "fulfilled" ? stRes.value : { active: false, connected: false, device_name: "" };
        const ready =
          phonesRes.status === "fulfilled"
            ? (phonesRes.value?.phones ?? []).find((p) => p.state === "device")
            : undefined;
        setActive(Boolean(st.active));
        setConnected(Boolean((st.active && st.connected) || ready));
        if (ready) {
          setDeviceName((ready.model || ready.serial).replace(/_/g, " "));
        } else if (st.active && st.device_name) {
          setDeviceName(st.device_name);
        } else if (!st.active) {
          setDeviceName(null);
        }
        if (!st.active) {
          return;
        }
        const items = await listMobileInbox(mode);
        if (cancelled) return;
        for (const item of items) {
          if (seenRef.current.has(item.id)) continue;
          seenRef.current.add(item.id);
          setReceivedCount((c) => c + 1);
          onReceiveRef.current(item);
          void deleteMobileInboxItem(item.id).catch(() => {});
        }
      } catch {
        // ignore transient polling errors
      }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), active ? 1000 : 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [mode, active]);

  return { active, connected, receivedCount, deviceName };
}

export default function MobilePairingWidget({ mode, onReceive, iconOnly = false }: Props) {
  const [open, setOpen] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);
  const [connected, setConnected] = useState(false);
  const [pairing, setPairing] = useState<MobilePairingInfo | null>(null);
  const [usbStatus, setUsbStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receivedCount, setReceivedCount] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const seenRef = useRef<Set<string>>(new Set());
  const onReceiveRef = useRef(onReceive);
  onReceiveRef.current = onReceive;

  const stopSession = useCallback(() => {
    setOpen(false);
    setSessionActive(false);
    setConnected(false);
    setPairing(null);
    setUsbStatus(null);
    setError(null);
    void stopMobilePairing().catch(() => {});
  }, []);

  const closePopupOnly = useCallback(() => {
    setOpen(false);
  }, []);

  async function toggle() {
    if (open) {
      closePopupOnly();
      return;
    }
    setError(null);
    setOpen(true);
    if (sessionActive && pairing) {
      return;
    }
    setConnected(false);
    setSessionActive(true);
    try {
      const info = await startMobilePairing(mode);
      setPairing(info);
      if (info.connected) {
        setConnected(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setSessionActive(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void getMobilePairingStatus()
      .then((st) => {
        if (cancelled || !st.active) return;
        setSessionActive(true);
        setConnected(Boolean(st.connected));
        setPairing(st);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        closePopupOnly();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closePopupOnly();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, closePopupOnly]);

  useEffect(() => {
    if (!sessionActive) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const st = await getMobilePairingStatus();
        if (cancelled) return;
        if (!st.active) {
          setSessionActive(false);
          setConnected(false);
          setPairing(null);
          setUsbStatus(null);
          return;
        }
        if (st.connected) {
          setConnected((prev) => {
            if (!prev) setOpen(false);
            return true;
          });
        }
        const items = await listMobileInbox(mode);
        if (cancelled) return;
        for (const item of items) {
          if (seenRef.current.has(item.id)) continue;
          seenRef.current.add(item.id);
          setReceivedCount((c) => c + 1);
          setConnected(true);
          setOpen(false);
          onReceiveRef.current(item);
          void deleteMobileInboxItem(item.id).catch(() => {});
        }
      } catch {
        // ignore transient polling errors
      }
    }, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionActive, open, mode]);

  return (
    <div ref={containerRef} style={{ display: "inline-flex", flexDirection: "column", gap: 6, position: "relative" }}>
      <button
        onClick={() => void toggle()}
        title={
          open
            ? "Close Phone Pairing"
            : sessionActive && connected
              ? `Phone Connected${receivedCount > 0 ? ` (${receivedCount})` : ""}`
              : "Pair Phone via QR"
        }
        aria-label="Pair Phone via QR"
        style={iconOnly ? { display: "inline-flex", alignItems: "center", gap: 4, padding: "6px 8px" } : undefined}
      >
        {iconOnly ? (
          <>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1" />
              <rect x="14" y="3" width="7" height="7" rx="1" />
              <rect x="3" y="14" width="7" height="7" rx="1" />
              <path d="M14 14h3v3h-3zM19 14h2v2h-2zM14 19h2v2h-2zM19 19h2v2h-2z" />
            </svg>
            {sessionActive && connected && (
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--x-success)" }} />
            )}
          </>
        ) : open ? (
          "Close Phone Pairing"
        ) : sessionActive && connected ? (
          `Phone Connected${receivedCount > 0 ? ` (${receivedCount})` : ""}`
        ) : (
          "Pair Phone via QR"
        )}
      </button>
      {open && (
        <div
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            marginTop: 6,
            zIndex: 30,
            width: 260,
            padding: 12,
            borderRadius: 10,
            background: "var(--x-l1)",
            border: "1px solid var(--x-border-strong)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.45)",
            display: "flex",
            flexDirection: "column",
            gap: 8,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 600 }}>Scan QR from Phone (same Wi-Fi/LAN)</div>
          <button
            onClick={async () => {
              setError(null);
              setUsbStatus(null);
              try {
                const res = await pairAdbMobile(mode);
                setSessionActive(true);
                setPairing({
                  active: res.active,
                  url: res.usb_url,
                  port: res.port,
                  qr_svg_data_url: res.qr_svg_data_url,
                });
                setUsbStatus(`USB ADB active (${res.serial})${res.opened_on_phone ? " — opened on phone browser" : ""}`);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          >
            Connect via USB Cable (ADB)
          </button>
          {usbStatus && <div style={{ fontSize: 11, color: "var(--x-success)" }}>{usbStatus}</div>}
          {error && <div style={{ fontSize: 12, color: "var(--x-danger)" }}>{error}</div>}
          {pairing?.qr_svg_data_url && (
            <img
              src={pairing.qr_svg_data_url}
              alt="Phone Pairing QR"
              style={{ width: 180, height: 180, alignSelf: "center", background: "#fff", borderRadius: 8, padding: 6 }}
            />
          )}
          {pairing?.url && (
            <div style={{ fontSize: 11, color: "var(--x-text-2)", wordBreak: "break-all", fontFamily: "monospace" }}>
              {pairing.url}
            </div>
          )}
          <div style={{ fontSize: 11, color: "var(--x-success)" }}>
            {connected ? `Phone connected · Received: ${receivedCount}` : `Received from phone: ${receivedCount}`}
          </div>
          {sessionActive && (
            <button onClick={stopSession} style={{ color: "var(--x-danger)" }}>
              Disconnect Phone
            </button>
          )}
        </div>
      )}
    </div>
  );
}
