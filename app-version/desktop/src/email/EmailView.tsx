import { type CSSProperties, useEffect, useState } from "react";
import MarkdownText from "../components/MarkdownText";
import {
  type EmailAccountInfo,
  type EmailFull,
  type EmailSummary,
  type GoogleAccountInfo,
  type GoogleOAuthStatus,
  connectEmailAccount,
  disconnectEmailAccount,
  disconnectGoogleAccount,
  googleOAuthStatus,
  listEmailAccounts,
  listEmails,
  listGoogleAccounts,
  readEmail,
  saveGoogleOAuthConfig,
  sendEmail,
  startGoogleOAuth,
} from "../lib/api";
import { getUserItem, setUserItem } from "../lib/userStorage";

const PROVIDER_LABELS: Record<string, string> = { gmail: "Gmail", yahoo: "Yahoo Mail", icloud: "iCloud Mail", custom: "Other (IMAP/SMTP)" };
const REFRESH_MS = 60000;
const ACTIVE_ACCOUNT_KEY = "email.activeAccountId";

interface Draft {
  to: string;
  subject: string;
  body: string;
  inReplyTo: string | null;
}

const paneStyle: CSSProperties = { display: "flex", flexDirection: "column", gap: 8, minHeight: 0 };

function shortDate(raw: string): string {
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function ConnectForm({ onConnected, onCancel }: { onConnected: (account: EmailAccountInfo) => void; onCancel?: () => void }) {
  const [provider, setProvider] = useState("gmail");
  const [address, setAddress] = useState("");
  const [password, setPassword] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [oauth, setOauth] = useState<GoogleOAuthStatus | null>(null);
  const [showOauthSetup, setShowOauthSetup] = useState(false);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [oauthWaiting, setOauthWaiting] = useState(false);

  useEffect(() => {
    void googleOAuthStatus().then(setOauth).catch(() => setOauth(null));
  }, []);

  async function signInWithGoogle() {
    setError(null);
    setBusy(true);
    try {
      if (showOauthSetup && clientId.trim()) {
        await saveGoogleOAuthConfig(clientId.trim(), clientSecret.trim());
        setShowOauthSetup(false);
      }
      const before = await listGoogleAccounts().catch(() => [] as GoogleAccountInfo[]);
      const beforeIds = new Set(before.map((a) => a.id));
      const { auth_url } = await startGoogleOAuth();
      await window.xone.openExternal(auth_url);
      setOauthWaiting(true);
      const deadline = Date.now() + 120_000;
      const timer = setInterval(() => {
        void listGoogleAccounts()
          .then((accounts) => {
            const added = accounts.find((a) => !beforeIds.has(a.id));
            if (added) {
              clearInterval(timer);
              setOauthWaiting(false);
              onConnected({ id: added.id, address: added.email, provider: "gmail_oauth", imap_host: "gmail_oauth" });
            } else if (Date.now() > deadline) {
              clearInterval(timer);
              setOauthWaiting(false);
            }
          })
          .catch(() => undefined);
      }, 1500);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("client id")) setShowOauthSetup(true);
      setError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const account = await connectEmailAccount({
        provider,
        address: address.trim(),
        password,
        ...(provider === "custom"
          ? { imap_host: imapHost.trim(), imap_port: 993, smtp_host: smtpHost.trim(), smtp_port: Number(smtpPort) || 465 }
          : {}),
      });
      onConnected(account);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 460, display: "flex", flexDirection: "column", gap: 10 }}>
      <p style={{ margin: 0, color: "var(--x-text-2)", fontSize: 13 }}>
        Connect an email account so you can read and send mail here — and so the Assistant can summarize your
        inbox and prepare replies (it never sends without you clicking Send). You can connect more than one.
      </p>
      <select value={provider} onChange={(e) => setProvider(e.target.value)}>
        {Object.entries(PROVIDER_LABELS).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </select>
      {provider === "gmail" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, padding: 12, borderRadius: 8, background: "var(--x-l2)", border: "1px solid var(--x-border)" }}>
          <button
            type="button"
            onClick={() => void signInWithGoogle()}
            disabled={busy || oauthWaiting}
            style={{ background: "#8ab4f8", color: "#202124", fontWeight: 600, border: "none", borderRadius: 8, padding: "8px 12px", cursor: "pointer" }}
          >
            {oauthWaiting ? "Waiting for Google sign-in in browser…" : "Sign in with Google (Gmail + Drive OAuth 2.0)"}
          </button>
          {!oauth?.client_configured && !showOauthSetup && (
            <button type="button" onClick={() => setShowOauthSetup(true)} style={{ fontSize: 12, textAlign: "left", background: "transparent", border: "none", color: "var(--x-info)", padding: 0, cursor: "pointer" }}>
              Configure Google OAuth Client ID…
            </button>
          )}
          {showOauthSetup && (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <p style={{ margin: 0, fontSize: 12, color: "var(--x-text-2)" }}>
                Create a <b>Desktop app</b> OAuth Client ID in Google Cloud Console (enable Gmail API &amp; Google Drive API):
              </p>
              <input placeholder="Google OAuth Client ID (*.apps.googleusercontent.com)" value={clientId} onChange={(e) => setClientId(e.target.value)} />
              <input type="password" placeholder="Client Secret (optional for Desktop PKCE)" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
            </div>
          )}
        </div>
      )}
      <input placeholder="Email address" value={address} onChange={(e) => setAddress(e.target.value)} />
      <input
        type="password"
        placeholder={provider === "gmail" ? "App Password (16 characters)" : "Password or app password"}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {provider === "custom" && (
        <div style={{ display: "flex", gap: 8 }}>
          <input style={{ flex: 1, minWidth: 0 }} placeholder="IMAP server (port 993)" value={imapHost} onChange={(e) => setImapHost(e.target.value)} />
          <input style={{ flex: 1, minWidth: 0 }} placeholder="SMTP server" value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} />
          <input style={{ width: 70 }} placeholder="Port" value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} />
        </div>
      )}
      {provider === "gmail" && (
        <p style={{ margin: 0, fontSize: 12, color: "var(--x-muted)" }}>
          Gmail needs an <b>App Password</b>, not your normal password: Google Account → Security → 2-Step Verification
          (turn it on) → App passwords → create one for "XMANDE". Outlook/Hotmail can't be connected this way (Microsoft
          only allows sign-in with OAuth there).
        </p>
      )}
      {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8 }}>
        <button onClick={connect} disabled={busy || !address.includes("@") || !password}>
          {busy ? "Connecting…" : "Connect"}
        </button>
        {onCancel && (
          <button onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

function Compose({ accountId, draft, onClose }: { accountId: string; draft: Draft; onClose: (sent: boolean) => void }) {
  const [to, setTo] = useState(draft.to);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      await sendEmail(accountId, { to: to.trim(), subject, body, inReplyTo: draft.inReplyTo });
      onClose(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <div style={{ ...paneStyle, flex: 1 }}>
      <input placeholder="To" value={to} onChange={(e) => setTo(e.target.value)} />
      <input placeholder="Subject" value={subject} onChange={(e) => setSubject(e.target.value)} />
      <textarea style={{ flex: 1, minHeight: 200, resize: "vertical" }} value={body} onChange={(e) => setBody(e.target.value)} />
      {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
      <div style={{ display: "flex", gap: 8 }}>
        <button onClick={send} disabled={busy || !to.includes("@") || !subject.trim()}>
          {busy ? "Sending…" : "Send"}
        </button>
        <button onClick={() => onClose(false)} disabled={busy}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export default function EmailView({ userId }: { userId: number }) {
  const [accounts, setAccounts] = useState<EmailAccountInfo[] | null>(null);
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [addingAccount, setAddingAccount] = useState(false);
  const [messages, setMessages] = useState<EmailSummary[]>([]);
  const [open, setOpen] = useState<EmailFull | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [query, setQuery] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function refreshAccounts(preferId?: string) {
    try {
      const { accounts: list } = await listEmailAccounts();
      setAccounts(list);
      setActiveAccountId((cur) => {
        const want = preferId ?? cur ?? getUserItem(ACTIVE_ACCOUNT_KEY) ?? undefined;
        if (want && list.some((a) => a.id === want)) return want;
        return list[0]?.id ?? null;
      });
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function refreshInbox(accountId: string) {
    setLoading(true);
    try {
      setMessages(await listEmails(accountId, { query: query.trim() || undefined, unreadOnly }));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refreshAccounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    if (activeAccountId) setUserItem(ACTIVE_ACCOUNT_KEY, activeAccountId);
  }, [activeAccountId]);

  useEffect(() => {
    if (!activeAccountId) return;
    setMessages([]);
    setOpen(null);
    void refreshInbox(activeAccountId);
    const id = setInterval(() => void refreshInbox(activeAccountId), REFRESH_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccountId, unreadOnly]);

  async function openMessage(m: EmailSummary) {
    if (!activeAccountId) return;
    setDraft(null);
    setNotice(null);
    try {
      setOpen(await readEmail(activeAccountId, m.uid));
      setMessages((prev) => prev.map((x) => (x.uid === m.uid ? { ...x, unread: false } : x)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function disconnectActive(account: EmailAccountInfo) {
    if (account.provider === "gmail_oauth") await disconnectGoogleAccount(account.id);
    else await disconnectEmailAccount(account.id);
    setOpen(null);
    await refreshAccounts();
  }

  if (!accounts) return <p>Loading…</p>;
  if (accounts.length === 0) {
    return <ConnectForm onConnected={(account) => void refreshAccounts(account.id)} />;
  }

  const active = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10, height: "100%", minHeight: 420 }}>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
        {accounts.map((a) => (
          <button
            key={a.id}
            onClick={() => setActiveAccountId(a.id)}
            style={{
              fontSize: 12,
              padding: "4px 10px",
              borderRadius: 999,
              border: "1px solid var(--x-border-strong)",
              background: a.id === active.id ? "var(--x-l3)" : "var(--x-l1)",
              fontWeight: a.id === active.id ? 700 : 400,
            }}
          >
            {a.address}
          </button>
        ))}
        <button onClick={() => setAddingAccount((v) => !v)} style={{ fontSize: 12 }}>
          {addingAccount ? "Cancel" : "+ Add account"}
        </button>
      </div>

      {addingAccount && (
        <div style={{ padding: 12, borderRadius: 8, border: "1px solid var(--x-border-strong)", background: "var(--x-l1)" }}>
          <ConnectForm
            onCancel={() => setAddingAccount(false)}
            onConnected={(account) => {
              setAddingAccount(false);
              void refreshAccounts(account.id);
            }}
          />
        </div>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input
          style={{ flex: 1, minWidth: 140 }}
          placeholder="Search sender or text…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void refreshInbox(active.id)}
        />
        <label style={{ fontSize: 12, color: "var(--x-text-2)", display: "flex", gap: 4, alignItems: "center" }}>
          <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> Unread
        </label>
        <button onClick={() => void refreshInbox(active.id)} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </button>
        <button onClick={() => { setOpen(null); setDraft({ to: "", subject: "", body: "", inReplyTo: null }); }}>Compose</button>
        <button onClick={() => void disconnectActive(active)} style={{ fontSize: 11 }}>
          Disconnect {active.address}
        </button>
      </div>
      {error && <p style={{ color: "var(--x-danger)", fontSize: 12, margin: 0 }}>{error}</p>}
      {notice && <p style={{ color: "var(--x-success)", fontSize: 12, margin: 0 }}>{notice}</p>}

      <div style={{ display: "flex", gap: 16, flex: 1, minHeight: 0 }}>
        <div style={{ ...paneStyle, flex: "0 0 38%", minWidth: 200, maxWidth: 380, overflow: "auto" }}>
          {messages.length === 0 && !loading && <p style={{ color: "var(--x-muted)", margin: 0 }}>No messages.</p>}
          {messages.map((m) => (
            <button
              key={m.uid}
              onClick={() => void openMessage(m)}
              style={{
                textAlign: "left",
                display: "block",
                padding: "7px 9px",
                borderRadius: 8,
                border: "1px solid var(--x-border)",
                background: open?.uid === m.uid ? "var(--x-l3)" : "var(--x-l1)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13 }}>
                <span style={{ fontWeight: m.unread ? 700 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {m.from_name}
                </span>
                <span style={{ fontSize: 11, color: "var(--x-muted)", flexShrink: 0 }}>{shortDate(m.date)}</span>
              </div>
              <div style={{ fontSize: 12, color: m.unread ? "var(--x-text)" : "var(--x-text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {m.subject}
              </div>
            </button>
          ))}
        </div>

        <div style={{ ...paneStyle, flex: 1, minWidth: 0 }}>
          {draft && (
            <Compose
              key={draft.inReplyTo ?? draft.to}
              accountId={active.id}
              draft={draft}
              onClose={(sent) => {
                setDraft(null);
                if (sent) setNotice("Email sent.");
              }}
            />
          )}
          {!draft && !open && <p style={{ color: "var(--x-muted)", margin: 0 }}>Select a message.</p>}
          {!draft && open && (
            <>
              <div style={{ fontSize: 16, fontWeight: 600 }}>{open.subject}</div>
              <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>
                {open.from_name} &lt;{open.from_address}&gt; · {new Date(open.date).toLocaleString()}
              </div>
              {open.attachments.length > 0 && (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>{"\u{1F4CE}"} {open.attachments.join(", ")}</div>
              )}
              <div style={{ display: "flex", gap: 8 }}>
                <button
                  onClick={() =>
                    setDraft({
                      to: open.from_address,
                      subject: open.subject.toLowerCase().startsWith("re:") ? open.subject : `Re: ${open.subject}`,
                      body: `\n\n---\n${open.from_name} wrote:\n${open.body.split("\n").map((l) => `> ${l}`).join("\n")}`,
                      inReplyTo: open.message_id || null,
                    })
                  }
                >
                  Reply
                </button>
              </div>
              <div
                style={{
                  flex: 1,
                  overflow: "auto",
                  overflowWrap: "anywhere",
                  fontSize: 13,
                  lineHeight: 1.5,
                  padding: "10px 12px",
                  borderRadius: 8,
                  border: "1px solid var(--x-border)",
                  background: "var(--x-l0)",
                }}
              >
                <MarkdownText text={open.body || "(empty message)"} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
