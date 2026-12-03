import { type CSSProperties, useEffect, useRef, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import {
  type TelegramDialog,
  type TelegramMessage,
  saveTelegramCredentials,
  telegramDialogs,
  telegramLogout,
  telegramMessages,
  telegramQrCancel,
  telegramQrPoll,
  telegramQrStart,
  telegramSend,
  telegramSendCode,
  telegramSignIn,
  telegramStatus,
} from "../lib/api";

type LoginStep = "auto" | "qr" | "phone" | "code" | "password";

const DIALOGS_POLL_MS = 15000;
const MESSAGES_POLL_MS = 7000;
const QR_POLL_MS = 1500;

const inputStyle: CSSProperties = {
  background: "var(--x-l0)",
  color: "var(--x-text)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 4,
  padding: "6px 8px",
  fontSize: 13,
};

/** The XMANDE account's number in the international form Telegram expects, or null
 * when there isn't a usable one (old sessions, or "tg:<id>" placeholder accounts). */
function telegramPhoneFrom(raw?: string): string | null {
  if (!raw || raw.startsWith("tg:")) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 7 ? `+${digits}` : null;
}

interface Props {
  userId: number;
  /** Phone number of the logged-in XMANDE account, used to connect Telegram without re-entering it. */
  accountPhone?: string;
}

export default function TelegramView({ userId, accountPhone }: Props) {
  const autoPhone = telegramPhoneFrom(accountPhone);
  const autoSentRef = useRef(false);
  const [autoNotice, setAutoNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [configured, setConfigured] = useState(false);
  const [loggedIn, setLoggedIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [apiId, setApiId] = useState("");
  const [apiHash, setApiHash] = useState("");
  const [devSetupOpen, setDevSetupOpen] = useState(false);

  const [loginStep, setLoginStep] = useState<LoginStep>(autoPhone ? "auto" : "qr");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const sessionRef = useRef(""); // intermediate (not-yet-fully-logged-in) Telethon session string
  const phoneCodeHashRef = useRef("");
  const [busy, setBusy] = useState(false);

  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState<"loading" | "pending" | "expired">("loading");
  const qrIdRef = useRef<string | null>(null);

  const [dialogs, setDialogs] = useState<TelegramDialog[]>([]);
  const [selected, setSelected] = useState<TelegramDialog | null>(null);
  const [messages, setMessages] = useState<TelegramMessage[]>([]);
  const [draft, setDraft] = useState("");

  async function refreshStatus() {
    const s = await telegramStatus();
    setConfigured(s.configured);
    setLoggedIn(s.logged_in);
    return s;
  }

  useEffect(() => {
    refreshStatus()
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  function stopActiveQr() {
    if (qrIdRef.current) {
      const id = qrIdRef.current;
      qrIdRef.current = null;
      void telegramQrCancel(id).catch(() => {});
    }
  }

  async function startQrLogin() {
    stopActiveQr();
    setError(null);
    setQrSvg(null);
    setQrStatus("loading");
    try {
      const res = await telegramQrStart();
      qrIdRef.current = res.qr_id;
      setQrSvg(res.qr_svg_data_url);
      setQrStatus("pending");
    } catch (err) {
      setQrStatus("expired");
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (loading || !configured || loggedIn || loginStep !== "qr") {
      stopActiveQr();
      return;
    }
    void startQrLogin();
    return () => {
      stopActiveQr();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, configured, loggedIn, loginStep, userId]);

  useEffect(() => {
    if (loginStep !== "qr" || qrStatus !== "pending" || !qrIdRef.current) return;
    const activeQrId = qrIdRef.current;
    let cancelled = false;
    const id = setInterval(async () => {
      if (cancelled) return;
      try {
        const res = await telegramQrPoll(activeQrId);
        if (cancelled) return;
        if (res.status === "ok") {
          clearInterval(id);
          qrIdRef.current = null;
          await refreshStatus();
        } else if (res.status === "needs_password") {
          clearInterval(id);
          qrIdRef.current = null;
          sessionRef.current = res.session ?? "";
          setLoginStep("password");
        } else if (res.status === "expired") {
          clearInterval(id);
          qrIdRef.current = null;
          setQrStatus("expired");
        } else if (res.status === "error") {
          clearInterval(id);
          qrIdRef.current = null;
          setQrStatus("expired");
          setError(res.error ?? "QR login failed.");
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    }, QR_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loginStep, qrStatus]);

  useEffect(() => {
    if (!loggedIn) return;
    let cancelled = false;
    async function load() {
      try {
        const d = await telegramDialogs();
        if (!cancelled) setDialogs(d);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    }
    void load();
    const id = setInterval(load, DIALOGS_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [loggedIn, userId]);

  useEffect(() => {
    if (!selected) return;
    const dialogId = selected.id;
    let cancelled = false;
    async function load() {
      try {
        const m = await telegramMessages(dialogId);
        if (!cancelled) setMessages(m);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    }
    void load();
    const id = setInterval(load, MESSAGES_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [selected, userId]);

  async function saveCredentials() {
    if (!apiId.trim() || !apiHash.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await saveTelegramCredentials(apiId.trim(), apiHash.trim());
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  /** Returns the error message on failure, or null on success. */
  async function sendCodeTo(target: string): Promise<string | null> {
    setBusy(true);
    setError(null);
    try {
      const res = await telegramSendCode(target);
      sessionRef.current = res.session;
      phoneCodeHashRef.current = res.phone_code_hash;
      setPhone(target);
      setCode("");
      setLoginStep("code");
      return null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      return message;
    } finally {
      setBusy(false);
    }
  }

  async function sendCode() {
    if (!phone.trim()) return;
    await sendCodeTo(phone.trim());
  }

  // Connect with the XMANDE account's own number: Telegram delivers the login code
  // as a message in the user's Telegram app, so only the code is left to enter.
  // Runs when the tab is opened (not on every XMANDE login) so codes aren't sent unasked.
  useEffect(() => {
    if (loading || !configured || loggedIn || loginStep !== "auto" || !autoPhone || autoSentRef.current) return;
    autoSentRef.current = true;
    void sendCodeTo(autoPhone).then((failure) => {
      if (failure) {
        setAutoNotice(`Couldn't send a code to ${autoPhone} (${failure}). Please log in with the QR code instead.`);
        setLoginStep("qr");
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, configured, loggedIn, loginStep, autoPhone]);

  async function verifyCode() {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await telegramSignIn({
        session: sessionRef.current,
        phone: phone.trim(),
        code: code.trim(),
        phone_code_hash: phoneCodeHashRef.current,
      });
      if (res.status === "needs_password") {
        sessionRef.current = res.session ?? sessionRef.current;
        setLoginStep("password");
      } else {
        await refreshStatus();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function verifyPassword() {
    if (!password.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await telegramSignIn({ session: sessionRef.current, password: password.trim() });
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await telegramLogout();
    setSelected(null);
    setDialogs([]);
    setMessages([]);
    setLoginStep("qr");
    setPhone("");
    setCode("");
    setPassword("");
    await refreshStatus();
  }

  async function send() {
    const text = draft.trim();
    if (!text || !selected) return;
    setDraft("");
    try {
      await telegramSend({ dialogId: selected.id, text });
      setMessages(await telegramMessages(selected.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  if (loading) return <p>Loading…</p>;

  if (!configured) {
    return (
      <div style={{ maxWidth: 440, display: "flex", flexDirection: "column", gap: 10 }}>
        <p style={{ fontSize: 13, color: "var(--x-text-2)", margin: 0 }}>
          Telegram integration isn't enabled in this XMANDE build yet. The developer needs to set{" "}
          <code>XONE_TELEGRAM_API_ID</code> and <code>XONE_TELEGRAM_API_HASH</code> in the <code>.env</code> file{" "}
          (once, for all users) so people can log in right away with a QR code.
        </p>
        <button
          onClick={() => setDevSetupOpen((v) => !v)}
          style={{ alignSelf: "flex-start", fontSize: 12, color: "var(--x-text-2)" }}
        >
          {devSetupOpen ? "Hide developer settings" : "Developer settings (enter API ID / Hash)…"}
        </button>
        {devSetupOpen && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 4 }}>
            <input style={inputStyle} placeholder="api_id" value={apiId} onChange={(e) => setApiId(e.target.value)} />
            <input
              style={inputStyle}
              placeholder="api_hash"
              type="password"
              value={apiHash}
              onChange={(e) => setApiHash(e.target.value)}
            />
            {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
            <button disabled={busy || !apiId.trim() || !apiHash.trim()} onClick={saveCredentials}>
              Save
            </button>
          </div>
        )}
      </div>
    );
  }

  if (!loggedIn) {
    return (
      <div style={{ maxWidth: 380, display: "flex", flexDirection: "column", gap: 10 }}>
        <h3 style={{ margin: 0 }}>Log in to Telegram</h3>
        {loginStep === "auto" && (
          <p style={{ fontSize: 12, color: "var(--x-text-2)", margin: 0 }}>
            Connecting Telegram account {autoPhone}… sending a login code.
          </p>
        )}
        {loginStep === "qr" && (
          <>
            {autoNotice && <p style={{ fontSize: 12, color: "var(--x-warn)", margin: 0 }}>{autoNotice}</p>}
            <p style={{ fontSize: 12, color: "var(--x-text-2)", margin: 0 }}>
              Open Telegram on your phone → <strong>Settings</strong> → <strong>Devices</strong> →{" "}
              <strong>Link Desktop Device</strong> → scan the QR code below:
            </p>
            <div
              style={{
                width: 220,
                height: 220,
                borderRadius: 10,
                background: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                overflow: "hidden",
              }}
            >
              {qrStatus === "loading" && <span style={{ color: "var(--x-muted)", fontSize: 12 }}>Loading QR…</span>}
              {qrStatus === "pending" && qrSvg && (
                <img src={qrSvg} alt="Telegram QR Login" style={{ width: "100%", height: "100%" }} />
              )}
              {qrStatus === "expired" && (
                <button onClick={() => void startQrLogin()} style={{ fontSize: 12 }}>
                  Refresh QR
                </button>
              )}
            </div>
            {qrStatus === "pending" && (
              <span style={{ fontSize: 12, color: "var(--x-muted)" }}>Waiting for a scan from Telegram on your phone…</span>
            )}
            <button
              onClick={() => {
                stopActiveQr();
                setError(null);
                setLoginStep("phone");
              }}
              style={{ alignSelf: "flex-start", fontSize: 12 }}
            >
              Or log in with phone number &amp; code
            </button>
          </>
        )}
        {loginStep === "phone" && (
          <>
            <input
              style={inputStyle}
              placeholder="+62812xxxxxxx"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && sendCode()}
            />
            <button disabled={busy || !phone.trim()} onClick={sendCode}>
              Send code
            </button>
            <button
              onClick={() => {
                setError(null);
                setLoginStep("qr");
              }}
              style={{ alignSelf: "flex-start", fontSize: 12 }}
            >
              Back to QR code login
            </button>
          </>
        )}
        {loginStep === "code" && (
          <>
            <p style={{ fontSize: 12, color: "var(--x-text-2)", margin: 0 }}>
              Telegram sent a login code for <strong>{phone}</strong> as a message in your Telegram app
              (from the official "Telegram" account). Enter it here:
            </p>
            <input
              style={inputStyle}
              placeholder="12345"
              value={code}
              autoFocus
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && verifyCode()}
            />
            <button disabled={busy || !code.trim()} onClick={verifyCode}>
              Verify
            </button>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button disabled={busy} onClick={() => void sendCodeTo(phone)} style={{ fontSize: 12 }}>
                Resend code
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setLoginStep("qr");
                }}
                style={{ fontSize: 12 }}
              >
                Use QR code
              </button>
              <button
                disabled={busy}
                onClick={() => {
                  setError(null);
                  setLoginStep("phone");
                }}
                style={{ fontSize: 12 }}
              >
                Other number
              </button>
            </div>
          </>
        )}
        {loginStep === "password" && (
          <>
            <p style={{ fontSize: 12, color: "var(--x-text-2)" }}>Two-step verification is on — enter your password.</p>
            <input
              style={inputStyle}
              type="password"
              placeholder="Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && verifyPassword()}
            />
            <button disabled={busy || !password.trim()} onClick={verifyPassword}>
              Verify
            </button>
          </>
        )}
        {error && <p style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</p>}
      </div>
    );
  }

  return (
    <div style={{ display: "flex", gap: 16, height: "100%", minHeight: 420 }}>
      {/* The chat list is secondary: it gets about a third (140–260px); the open conversation gets the rest. */}
      <div style={{ flex: "0 0 32%", minWidth: 140, maxWidth: 260, minHeight: 0, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontSize: 12, color: "var(--x-muted)" }}>{dialogs.length} chats</span>
          <button onClick={logout} style={{ fontSize: 11 }}>
            Log out
          </button>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 4, overflow: "auto" }}>
          {dialogs.map((d) => (
            <button
              key={d.id}
              onClick={() => setSelected(d)}
              style={{
                textAlign: "left",
                padding: "6px 8px",
                borderRadius: 6,
                border: "1px solid var(--x-border)",
                background: selected?.id === d.id ? "var(--x-l3)" : "var(--x-l1)",
                color: "var(--x-text)",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
                <span>
                  {d.kind === "group" ? "\u{1F465} " : d.kind === "channel" ? "\u{1F4E2} " : ""}
                  {d.name}
                </span>
                {d.unread_count > 0 && <span style={{ color: "var(--x-info)" }}>{d.unread_count}</span>}
              </div>
              {d.last_message && (
                <div
                  style={{
                    fontSize: 11,
                    color: "var(--x-muted)",
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                  }}
                >
                  {d.last_message}
                </div>
              )}
            </button>
          ))}
        </div>
      </div>

      <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {error && <p style={{ color: "var(--x-danger)", fontSize: 12 }}>{error}</p>}
        {!selected && <p style={{ color: "var(--x-muted)" }}>Select a chat, group, or channel.</p>}
        {selected && (
          <>
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: 6,
                flex: 1,
                minHeight: 0,
                overflow: "auto",
                // Bleed into the window's right padding so the scrollbar sits on the window
                // edge, while the padding keeps bubbles aligned with the input row below.
                marginRight: "calc(-1 * var(--x-window-pad))",
                paddingRight: "var(--x-window-pad)",
              }}
            >
              {messages.map((m) => (
                <div key={m.id} style={{ alignSelf: m.out ? "flex-end" : "flex-start", maxWidth: "85%" }}>
                  <div
                    style={{
                      background: m.out ? "#2a4d6e" : "var(--x-l1)",
                      border: "1px solid var(--x-border)",
                      borderRadius: 8,
                      padding: "6px 10px",
                      fontSize: 13,
                      overflowWrap: "anywhere",
                    }}
                  >
                    <MarkdownText text={m.text} />
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <input
                style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && send()}
                placeholder={`Message ${selected.name}...`}
              />
              <button onClick={send}>Send</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
