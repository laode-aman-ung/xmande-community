/**
 * Settings → Profil Pengguna: the XMANDE account.
 *
 * - Nomor kontak: Phone 1 is the sign-in number and the account's ID (WhatsApp-style; changing
 *   it needs a code sent to the new number), Phone 2, 3… are extra numbers (＋ to add).
 * - Email: one or more (＋ to add); the first is the main one.
 * - Mode autentikasi: a code, a PIN, a password, or the fingerprint (Windows Hello on this PC).
 * - Nama: how XMANDE and contacts see you.
 * - Informasi lain: free text about the user, edited here or kept up to date by the Assistant.
 */
import { type CSSProperties, useEffect, useState } from "react";
import {
  type Account,
  AUTH_MODES,
  type AuthMode,
  changeNumberRequest,
  changeNumberVerify,
  getAccount,
  setAuthMode,
  updateAccount,
} from "../lib/accountApi";
import { getUserProfile, updateUserProfile } from "../lib/api";

const SESSION_KEY = "xone.session";
const card: CSSProperties = { display: "flex", flexDirection: "column", gap: 12, padding: 14, background: "var(--x-l1)", borderRadius: 10, border: "1px solid var(--x-border)" };
const label: CSSProperties = { fontSize: 12, fontWeight: 600, color: "var(--x-text-2)", textTransform: "uppercase", letterSpacing: 0.4 };
const row: CSSProperties = { display: "flex", gap: 8, alignItems: "center" };
const hint: CSSProperties = { fontSize: 12, color: "var(--x-muted)" };
const badge: CSSProperties = { fontSize: 11, padding: "2px 8px", borderRadius: 999, background: "var(--x-tint-info)", color: "var(--x-info)", whiteSpace: "nowrap" };

function session(): { token: string; userId?: number; username?: string; phoneNumber?: string } | null {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) ?? "null");
  } catch {
    return null;
  }
}

function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  const m = text.match(/^\d{3}:\s*(\{[\s\S]*\})$/);
  if (m) {
    try {
      const d = (JSON.parse(m[1]) as { detail?: unknown }).detail;
      if (typeof d === "string") return d;
    } catch {
      /* not JSON */
    }
  }
  return text.replace(/^\d{3}:\s*/, "");
}

/** A list of inputs with ✕ per row and a ＋ button. */
function ListField({ items, onChange, placeholder, addLabel, type }: { items: string[]; onChange: (v: string[]) => void; placeholder: (i: number) => string; addLabel: string; type: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {items.map((value, i) => (
        <div key={i} style={row}>
          <input type={type} style={{ flex: 1, minWidth: 0 }} placeholder={placeholder(i)} value={value} onChange={(e) => onChange(items.map((x, j) => (j === i ? e.target.value : x)))} />
          <button type="button" title="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))}>
            ✕
          </button>
        </div>
      ))}
      <div>
        <button type="button" onClick={() => onChange([...items, ""])}>
          ＋ {addLabel}
        </button>
      </div>
    </div>
  );
}

export default function AccountProfileSection() {
  const token = session()?.token ?? "";
  const [account, setAccount] = useState<Account | null>(null);
  const [name, setName] = useState("");
  const [phones, setPhones] = useState<string[]>([]);
  const [emails, setEmails] = useState<string[]>([]);
  const [info, setInfo] = useState("");
  const [infoMeta, setInfoMeta] = useState("");
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // Change Phone 1
  const [changing, setChanging] = useState<{ phone: string; code: string; sent: boolean; dev?: string | null } | null>(null);

  const fail = (err: unknown) => setMessage({ text: errorText(err), error: true });

  function apply(a: Account) {
    setAccount(a);
    setName(a.display_name || a.username);
    setPhones(a.extra_phones);
    setEmails(a.emails.length ? a.emails : [""]);
  }

  const loadInfo = () =>
    getUserProfile()
      .then((p) => {
        setInfo(p.notes ?? "");
        const meta = p as unknown as { notes_updated_by?: string; notes_updated_at?: number };
        setInfoMeta(
          meta.notes_updated_at
            ? `Last updated ${meta.notes_updated_by === "assistant" ? "by Assistant" : "by you"} · ${new Date(meta.notes_updated_at * 1000).toLocaleString("en-US")}`
            : "",
        );
      })
      .catch(() => undefined);

  useEffect(() => {
    if (!token) return;
    getAccount(token)
      .then(apply)
      .catch(async () => {
        const s = session();
        const prof = await getUserProfile().catch(() => null);
        apply({
          user_id: s?.userId ?? 0,
          username: prof?.display_name || s?.username || "",
          phone_number: prof?.phone_number || s?.phoneNumber || "",
          extra_phones: [],
          emails: prof?.email ? [prof.email] : [],
          auth_mode: "otp",
          fingerprint_devices: 0,
          display_name: prof?.display_name || s?.username || "",
        });
      });
    void loadInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  if (!token) return null;
  if (!account) return <div style={hint}>Loading…</div>;

  async function saveProfile() {
    setBusy(true);
    setMessage(null);
    try {
      let savedDisplayName = name;
      try {
        const saved = await updateAccount(token, { display_name: name, extra_phones: phones, emails });
        apply(saved);
        savedDisplayName = saved.display_name || name;
        await updateUserProfile({
          display_name: saved.display_name,
          phone_number: [saved.phone_number, ...saved.extra_phones].join(", "),
          email: saved.emails.join(", "),
        }).catch(() => undefined);
      } catch {
        const prof = await updateUserProfile({
          display_name: name,
          phone_number: [account?.phone_number ?? "", ...phones].filter(Boolean).join(", "),
          email: emails.filter(Boolean).join(", "),
        });
        savedDisplayName = prof.display_name || name;
      }
      if (savedDisplayName) {
        window.dispatchEvent(new CustomEvent("xone-profile-updated", { detail: { displayName: savedDisplayName } }));
      }
      setMessage({ text: "Profile saved." });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  async function saveInfo() {
    setBusy(true);
    try {
      await updateUserProfile({ notes: info, ...({ notes_updated_by: "user" } as object) });
      await loadInfo();
      setMessage({ text: "Additional info saved." });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <div style={card}>
        {/* Name */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={label}>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" />
          <span style={hint}>Username (handle): @{account.username}</span>
        </div>

        {/* Phones */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={label}>Phone Numbers</span>
          <div style={row}>
            <input style={{ flex: 1, minWidth: 0 }} value={account.phone_number} readOnly title="Login phone number and account ID" />
            <span style={badge}>Phone 1 · login & account ID</span>
            {!changing && (
              <button type="button" onClick={() => setChanging({ phone: "", code: "", sent: false })}>
                Change
              </button>
            )}
          </div>
          {changing && (
            <div style={{ ...row, flexWrap: "wrap", background: "var(--x-l2)", borderRadius: 8, padding: 8 }}>
              <input style={{ flex: 1, minWidth: 160 }} placeholder="New login phone number" value={changing.phone} disabled={changing.sent} onChange={(e) => setChanging({ ...changing, phone: e.target.value })} />
              {!changing.sent ? (
                <button
                  type="button"
                  disabled={busy || !changing.phone.trim()}
                  onClick={() =>
                    void changeNumberRequest(token, changing.phone.trim())
                      .then((r) => setChanging({ ...changing, sent: true, dev: r.dev_otp }))
                      .catch(fail)
                  }
                >
                  Send code
                </button>
              ) : (
                <>
                  <input style={{ width: 110 }} placeholder="6-digit code" value={changing.code} onChange={(e) => setChanging({ ...changing, code: e.target.value })} />
                  <button
                    type="button"
                    disabled={busy || !changing.code.trim()}
                    onClick={() =>
                      void changeNumberVerify(token, changing.phone.trim(), changing.code.trim())
                        .then((a) => {
                          apply(a);
                          const s = session();
                          if (s) localStorage.setItem(SESSION_KEY, JSON.stringify({ ...s, phoneNumber: a.phone_number }));
                          setChanging(null);
                          setMessage({ text: `Login phone is now ${a.phone_number}. Previous number moved to Phone 2.` });
                        })
                        .catch(fail)
                    }
                  >
                    Verify
                  </button>
                  {changing.dev && <span style={hint}>(dev mode: code is {changing.dev})</span>}
                </>
              )}
              <button type="button" onClick={() => setChanging(null)}>
                Cancel
              </button>
            </div>
          )}
          <ListField items={phones} onChange={setPhones} type="tel" placeholder={(i) => `Phone ${i + 2}`} addLabel="Phone" />
        </div>

        {/* Emails */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <span style={label}>Email</span>
          <ListField items={emails} onChange={setEmails} type="email" placeholder={(i) => (i === 0 ? "Primary email" : `Email ${i + 1}`)} addLabel="Email" />
        </div>

        <div style={row}>
          <button type="button" disabled={busy} onClick={() => void saveProfile()}>
            Save Profile
          </button>
        </div>
      </div>

      <h3 style={{ marginTop: 18 }}>Additional Info</h3>
      <div style={card}>
        <span style={hint}>Other details about you for XMANDE to remember (work, habits, preferences…). You can edit this yourself, and Assistant also updates it as you chat.</span>
        <textarea rows={8} value={info} onChange={(e) => setInfo(e.target.value)} placeholder="e.g., Computational chemistry researcher in Gorontalo. Team meeting every Monday at 9 AM." />
        <div style={{ ...row, justifyContent: "space-between" }}>
          <span style={hint}>{infoMeta}</span>
          <button type="button" disabled={busy} onClick={() => void saveInfo()}>
            Save Info
          </button>
        </div>
      </div>
      {message && <div style={{ marginTop: 8, fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </section>
  );
}

export function AccountAuthSection() {
  const token = session()?.token ?? "";
  const [account, setAccount] = useState<Account | null>(null);
  const [mode, setMode] = useState<AuthMode>("otp");
  const [newSecret, setNewSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [currentSecret, setCurrentSecret] = useState("");
  const [helloOk, setHelloOk] = useState<boolean | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    getAccount(token)
      .then((a) => {
        setAccount(a);
        setMode(a.auth_mode);
      })
      .catch(async () => {
        const s = session();
        const prof = await getUserProfile().catch(() => null);
        setAccount({
          user_id: s?.userId ?? 0,
          username: prof?.display_name || s?.username || "",
          phone_number: prof?.phone_number || s?.phoneNumber || "",
          extra_phones: [],
          emails: prof?.email ? [prof.email] : [],
          auth_mode: "otp",
          fingerprint_devices: 0,
          display_name: prof?.display_name || s?.username || "",
        });
        setMode("otp");
      });
    void window.xone.helloAvailable?.().then(setHelloOk).catch(() => setHelloOk(false));
  }, [token]);

  if (!token) return null;
  if (!account) return <div style={hint}>Loading…</div>;

  async function saveMode() {
    if (!account) return;
    setMessage(null);
    if ((mode === "pin" || mode === "password") && newSecret !== confirmSecret) {
      return setMessage({ text: `${mode === "pin" ? "PIN" : "Password"} confirmation does not match.`, error: true });
    }
    setBusy(true);
    try {
      if (mode === "fingerprint" && !(await window.xone.helloVerify("Enable fingerprint sign-in on XMANDE"))) {
        throw new Error("Fingerprint was not confirmed by Windows Hello.");
      }
      const now = await setAuthMode(token, account.phone_number, {
        mode,
        secret: mode === "pin" || mode === "password" ? newSecret : undefined,
        current_secret: currentSecret || undefined,
        device_label: "This PC",
      });
      setAccount({ ...account, auth_mode: now });
      setNewSecret("");
      setConfirmSecret("");
      setCurrentSecret("");
      setMessage({ text: `Authentication method: ${AUTH_MODES.find((m) => m.id === now)?.title}.` });
    } catch (err) {
      setMessage({ text: errorText(err), error: true });
    } finally {
      setBusy(false);
    }
  }

  const needsCurrent = account.auth_mode === "pin" || account.auth_mode === "password";
  const modeChanged = mode !== account.auth_mode || mode === "pin" || mode === "password";

  return (
    <section>
      <div style={card}>
        <span style={hint}>How you sign in to XMANDE after entering your login phone number. A verification code can always be used as a backup if you forget.</span>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 8 }}>
          {AUTH_MODES.map((m) => {
            const disabled = m.id === "fingerprint" && helloOk === false;
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                disabled={disabled}
                onClick={() => setMode(m.id)}
                style={{
                  textAlign: "left",
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: `1.5px solid ${active ? "var(--x-accent)" : "var(--x-border-strong)"}`,
                  background: active ? "var(--x-accent-soft)" : "var(--x-l1)",
                }}
              >
                <div style={{ fontWeight: 600, fontSize: 13 }}>
                  {m.id === "otp" ? "🔢" : m.id === "pin" ? "🔐" : m.id === "password" ? "🔑" : "👆"} {m.title}
                  {account.auth_mode === m.id && <span style={{ ...badge, marginLeft: 6 }}>active</span>}
                </div>
                <div style={{ fontSize: 11, color: "var(--x-muted)", marginTop: 2 }}>{disabled ? "Windows Hello is not set up on this PC" : m.detail}</div>
              </button>
            );
          })}
        </div>
        {(mode === "pin" || mode === "password") && (
          <div style={{ ...row, flexWrap: "wrap" }}>
            <input
              type="password"
              inputMode={mode === "pin" ? "numeric" : "text"}
              placeholder={mode === "pin" ? "New PIN (4–8 digits)" : "New password"}
              value={newSecret}
              onChange={(e) => setNewSecret(mode === "pin" ? e.target.value.replace(/\D/g, "").slice(0, 8) : e.target.value)}
            />
            <input
              type="password"
              inputMode={mode === "pin" ? "numeric" : "text"}
              placeholder="Confirm"
              value={confirmSecret}
              onChange={(e) => setConfirmSecret(mode === "pin" ? e.target.value.replace(/\D/g, "").slice(0, 8) : e.target.value)}
            />
          </div>
        )}
        {mode === "fingerprint" && <span style={hint}>Windows Hello will ask for your fingerprint to enable. The device key is stored encrypted by Windows on this PC.</span>}
        {needsCurrent && modeChanged && (
          <input type="password" placeholder={`Current ${account.auth_mode === "pin" ? "PIN" : "password"}`} value={currentSecret} onChange={(e) => setCurrentSecret(e.target.value)} />
        )}
        <div style={row}>
          <button type="button" disabled={busy || !modeChanged || ((mode === "pin" || mode === "password") && !newSecret)} onClick={() => void saveMode()}>
            Apply
          </button>
        </div>
      </div>
      {message && <div style={{ marginTop: 8, fontSize: 12, color: message.error ? "var(--x-danger)" : "var(--x-success)" }}>{message.text}</div>}
    </section>
  );
}
