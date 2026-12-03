import { type CSSProperties, useEffect, useState } from "react";
import {
  type WhatsAppMessage,
  disconnectWhatsApp,
  saveWhatsAppCredentials,
  whatsappMessages,
  whatsappSend,
  whatsappStatus,
} from "../lib/api";

const MESSAGES_POLL_MS = 10000;
const WHATSAPP_DOCS_URL = "https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started";

const inputStyle: CSSProperties = {
  background: "var(--x-l0)",
  color: "var(--x-text)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 4,
  padding: "6px 8px",
  fontSize: 13,
};

const fieldLabelStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 4, fontSize: 12 };

interface Props {
  userId: number;
}

export default function WhatsAppView({ userId }: Props) {
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [displayPhoneNumber, setDisplayPhoneNumber] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [displayPhoneInput, setDisplayPhoneInput] = useState("");

  const [messages, setMessages] = useState<WhatsAppMessage[]>([]);
  const [to, setTo] = useState("");
  const [text, setText] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  async function refreshStatus() {
    try {
      const st = await whatsappStatus();
      setConfigured(st.configured);
      setDisplayPhoneNumber(st.display_phone_number);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function refreshMessages() {
    try {
      setMessages(await whatsappMessages());
    } catch {
      // Keep showing the last known list rather than clearing it on a transient error.
    }
  }

  useEffect(() => {
    void refreshStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    if (!configured) return;
    void refreshMessages();
    const id = setInterval(() => void refreshMessages(), MESSAGES_POLL_MS);
    return () => clearInterval(id);
  }, [configured]);

  async function saveCredentials() {
    setBusy(true);
    setError(null);
    try {
      await saveWhatsAppCredentials({
        phoneNumberId: phoneNumberId.trim(),
        accessToken: accessToken.trim(),
        appSecret: appSecret.trim(),
        verifyToken: verifyToken.trim(),
        displayPhoneNumber: displayPhoneInput.trim(),
      });
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      await disconnectWhatsApp();
      await refreshStatus();
      setMessages([]);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    setSending(true);
    setSendError(null);
    setNotice(null);
    try {
      await whatsappSend({ to: to.trim(), text });
      setNotice(`Sent to ${to}.`);
      setText("");
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  if (loading) return <p>Loading…</p>;

  if (!configured) {
    return (
      <div style={{ maxWidth: 520, display: "flex", flexDirection: "column", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--x-text-2)", fontSize: 13 }}>
          Connect your own WhatsApp Business account (Meta's official Cloud API) so the Assistant can read and
          send WhatsApp messages. Contacts are the ones you add in Contacts with a WhatsApp number — nothing is
          auto-discovered.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label style={fieldLabelStyle}>
            <span>Phone Number ID</span>
            <input style={inputStyle} value={phoneNumberId} onChange={(e) => setPhoneNumberId(e.target.value)} />
          </label>
          <label style={fieldLabelStyle}>
            <span>Access Token (System User, long-lived)</span>
            <input style={inputStyle} type="password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} />
          </label>
          <label style={fieldLabelStyle}>
            <span>App Secret</span>
            <input style={inputStyle} type="password" value={appSecret} onChange={(e) => setAppSecret(e.target.value)} />
          </label>
          <label style={fieldLabelStyle}>
            <span>Verify Token (any string you choose)</span>
            <input style={inputStyle} value={verifyToken} onChange={(e) => setVerifyToken(e.target.value)} />
          </label>
          <label style={fieldLabelStyle}>
            <span>Display phone number (optional, for your own reference)</span>
            <input style={inputStyle} placeholder="+6281234567890" value={displayPhoneInput} onChange={(e) => setDisplayPhoneInput(e.target.value)} />
          </label>
        </div>

        <div style={{ padding: 10, borderRadius: 8, background: "var(--x-l1)", border: "1px solid var(--x-border)", fontSize: 12, color: "var(--x-text-2)" }}>
          <p style={{ margin: "0 0 6px" }}>
            To receive messages, XMANDE needs a public HTTPS webhook — your computer doesn't have one by default.
            Run a tunnel (e.g. <code>ngrok http 8765</code>), then in your Meta App Dashboard set the webhook
            callback URL to your tunnel's address followed by <code>/whatsapp/webhook</code> (e.g.{" "}
            <code>https://your-tunnel.ngrok-free.app/whatsapp/webhook</code>), using the same Verify Token above.
            Sending messages works without a tunnel.
          </p>
          <button
            type="button"
            onClick={() => void window.xone.openExternal(WHATSAPP_DOCS_URL)}
            style={{ background: "transparent", border: "none", color: "var(--x-info)", padding: 0, cursor: "pointer", fontSize: 12 }}
          >
            Meta's WhatsApp Business Platform docs →
          </button>
        </div>

        {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
        <button
          onClick={() => void saveCredentials()}
          disabled={busy || !phoneNumberId.trim() || !accessToken.trim() || !appSecret.trim() || !verifyToken.trim()}
        >
          {busy ? "Saving…" : "Save"}
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%", minHeight: 420 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 12, color: "var(--x-muted)" }}>{displayPhoneNumber || "WhatsApp Business"}</span>
        <button onClick={() => void refreshMessages()} style={{ fontSize: 11 }}>
          Refresh
        </button>
        <button onClick={() => void disconnect()} disabled={busy} style={{ fontSize: 11 }}>
          Disconnect
        </button>
      </div>
      {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}

      <div style={{ flex: 1, minHeight: 0, overflow: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
        {messages.length === 0 && <p style={{ color: "var(--x-muted)", margin: 0 }}>No messages yet.</p>}
        {messages.map((m) => (
          <div
            key={m.id}
            style={{ padding: "7px 9px", borderRadius: 8, border: "1px solid var(--x-border)", background: "var(--x-l1)" }}
          >
            <div style={{ fontSize: 11, color: "var(--x-muted)" }}>{m.from}</div>
            <div style={{ fontSize: 13 }}>{m.text}</div>
          </div>
        ))}
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
        <input
          style={inputStyle}
          placeholder="Contact name or phone number (e.g. +6281234567890)"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        <textarea style={{ ...inputStyle, minHeight: 60, resize: "vertical" }} value={text} onChange={(e) => setText(e.target.value)} />
        {sendError && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{sendError}</p>}
        {notice && <p style={{ color: "var(--x-success)", fontSize: 12, margin: 0 }}>{notice}</p>}
        <button onClick={() => void send()} disabled={sending || !to.trim() || !text.trim()}>
          {sending ? "Sending…" : "Send"}
        </button>
      </div>
    </div>
  );
}
