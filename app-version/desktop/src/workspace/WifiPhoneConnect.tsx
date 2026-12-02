/** Connect an Android phone over Wi-Fi (Android 11+ "Wireless debugging"): pair once with the
 * code the phone shows, then connect. Used in the Actuators popup and the Connect wizard. */
import { type CSSProperties, useState } from "react";
import { androidWifiConnect, androidWifiPair } from "../lib/androidApi";

const chip: CSSProperties = {
  background: "var(--x-l4)",
  border: "none",
  color: "var(--x-text)",
  borderRadius: 8,
  padding: "6px 10px",
  fontSize: 12,
  cursor: "pointer",
};

/** "host:port" -> [host, port], or null. */
export function splitEndpoint(text: string): [string, number] | null {
  const m = text.trim().match(/^(.+):(\d{1,5})$/);
  return m ? [m[1], Number(m[2])] : null;
}

const fieldStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  background: "var(--x-l4)",
  color: "var(--x-text)",
  border: "none",
  borderRadius: 8,
  padding: "6px 8px",
  fontSize: 12,
};

/** Wireless debugging (Android 11+): pair once with the code the phone shows, then connect. */
export default function WifiPhoneConnect({ onDone, startOpen = false }: { onDone: () => void; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [pairAt, setPairAt] = useState("");
  const [code, setCode] = useState("");
  const [connectAt, setConnectAt] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);

  async function step(fn: () => Promise<string>) {
    try {
      setMessage({ text: await fn() });
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : String(err), error: true });
    }
    onDone();
  }

  if (!open) {
    return (
      <div style={{ padding: "0 16px 12px" }}>
        <button type="button" style={chip} onClick={() => setOpen(true)}>
          📶 Connect a phone over Wi-Fi…
        </button>
      </div>
    );
  }
  const pairTarget = splitEndpoint(pairAt);
  const connectTarget = splitEndpoint(connectAt);
  return (
    <div style={{ padding: "0 16px 12px", display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
      <div style={{ color: "var(--x-text-2)", lineHeight: 1.45 }}>
        On the phone (same Wi-Fi): Developer options → Wireless debugging. Pair once with "Pair device with pairing code",
        then connect to the IP address &amp; port shown on the Wireless debugging screen.
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <input style={fieldStyle} placeholder="Pairing IP:port" value={pairAt} onChange={(e) => setPairAt(e.target.value)} />
        <input style={{ ...fieldStyle, flex: "0 0 74px" }} placeholder="Code" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} />
        <button type="button" style={chip} disabled={!pairTarget || code.length !== 6} onClick={() => pairTarget && void step(() => androidWifiPair(pairTarget[0], pairTarget[1], code))}>
          Pair
        </button>
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <input style={fieldStyle} placeholder="Phone IP:port" value={connectAt} onChange={(e) => setConnectAt(e.target.value)} />
        <button type="button" style={chip} disabled={!connectTarget} onClick={() => connectTarget && void step(() => androidWifiConnect(connectTarget[0], connectTarget[1]))}>
          Connect
        </button>
      </div>
      {message && <div style={{ color: message.error ? "var(--x-danger)" : "var(--x-success)", wordBreak: "break-word" }}>{message.text}</div>}
    </div>
  );
}
