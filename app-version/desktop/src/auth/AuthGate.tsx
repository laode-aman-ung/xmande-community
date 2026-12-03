import { useEffect, useRef, useState } from "react";
import {
  type AuthSession,
  authTelegramConfigured,
  authTelegramFinish,
  authTelegramPoll,
  authTelegramStart,
  requestOtp,
  verifyOtp,
} from "../lib/api";
import { type AuthMode, loginWithFingerprint, loginWithSecret } from "../lib/accountApi";

interface Props {
  onAuthenticated: (session: AuthSession) => void;
  onCancel?: () => void;
}

type Stage = "phone" | "otp" | "secret" | "fingerprint" | "telegram-wait" | "telegram-username";

const TELEGRAM_POLL_MS = 1500;

export default function AuthGate({ onAuthenticated, onCancel }: Props) {
  const [stage, setStage] = useState<Stage>("phone");
  const [phone] = useState("");
  const [otp, setOtp] = useState("");
  const [username, setUsername] = useState("");
  const [mode] = useState<AuthMode>("otp");
  const [secret, setSecret] = useState("");
  const [devOtp, setDevOtp] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [telegramAvailable, setTelegramAvailable] = useState(false);
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const telegramSessionRef = useRef<string | null>(null);

  useEffect(() => {
    authTelegramConfigured()
      .then(setTelegramAvailable)
      .catch(() => setTelegramAvailable(false));
  }, []);

  useEffect(() => {
    if (stage !== "telegram-wait" || !telegramSessionRef.current) return;
    const sessionId = telegramSessionRef.current;
    let cancelled = false;
    let handlingVerified = false;

    const id = setInterval(async () => {
      if (cancelled || handlingVerified) return;
      try {
        const res = await authTelegramPoll(sessionId);
        if (cancelled || handlingVerified) return;
        if (res.status === "expired") {
          clearInterval(id);
          telegramSessionRef.current = null;
          setTelegramDeepLink(null);
          setError("Login link expired. Try again.");
          setStage("phone");
        } else if (res.status === "verified") {
          handlingVerified = true;
          clearInterval(id);
          try {
            const session = await authTelegramFinish(sessionId);
            if (!cancelled) onAuthenticated(session);
          } catch {
            // Brand-new Telegram account: needs a display name first.
            if (!cancelled) {
              if (res.suggested_username) {
                const clean = res.suggested_username.trim().replace(/^@+/, "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
                setUsername((prev) => prev || clean || res.suggested_username || "");
              }
              setStage("telegram-username");
            }
          }
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    }, TELEGRAM_POLL_MS);

    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  function cancelTelegramLogin() {
    telegramSessionRef.current = null;
    setTelegramDeepLink(null);
    setError(null);
    setStage("phone");
  }

  async function startTelegramLogin() {
    setError(null);
    setBusy(true);
    try {
      const res = await authTelegramStart();
      telegramSessionRef.current = res.session_id;
      setTelegramDeepLink(res.deep_link);
      setStage("telegram-wait");
      await window.xone.openExternal(res.deep_link);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function finishTelegramLogin() {
    if (!username.trim() || !telegramSessionRef.current || busy) return;
    setError(null);
    setBusy(true);
    try {
      const session = await authTelegramFinish(telegramSessionRef.current, username.trim());
      telegramSessionRef.current = null;
      setTelegramDeepLink(null);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function signInWithSecret() {
    if (!secret || busy) return;
    setError(null);
    setBusy(true);
    try {
      onAuthenticated(await loginWithSecret(phone.trim(), secret));
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^\d{3}:\s*/, "") : String(err));
      setSecret("");
    } finally {
      setBusy(false);
    }
  }

  async function useFingerprint() {
    setError(null);
    setBusy(true);
    try {
      onAuthenticated(await loginWithFingerprint(phone.trim()));
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^\d{3}:\s*/, "") : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function sendCode(force = false) {
    if (!phone.trim() || (busy && !force)) return;
    setError(null);
    setBusy(true);
    try {
      const res = await requestOtp(phone.trim());
      setDevOtp(res.dev_otp);
      setStage("otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!otp.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      const session = await verifyOtp(phone.trim(), otp.trim(), username.trim() || undefined);
      onAuthenticated(session);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        height: "100vh",
        fontFamily: "var(--x-font-sans)",
      }}
    >
      <div style={{ width: 320, display: "flex", flexDirection: "column", gap: 10 }}>
        <h2 style={{ textAlign: "center", marginBottom: 0 }}>XMANDE</h2>
        {stage === "phone" && (
          <>
            <p style={{ textAlign: "center", color: "var(--x-text-2)" }}>
              Sign in or register using your Telegram account.
            </p>
            {telegramAvailable ? (
              <button onClick={startTelegramLogin} disabled={busy}>
                Log in with Telegram
              </button>
            ) : (
              <button
                onClick={() => {
                  setError(null);
                  authTelegramConfigured()
                    .then(setTelegramAvailable)
                    .catch(() => setTelegramAvailable(false));
                }}
                disabled={busy}
              >
                Connect to Telegram Login
              </button>
            )}
          </>
        )}
        {stage === "otp" && (
          <>
            <p style={{ textAlign: "center", color: "var(--x-text-2)" }}>
              Enter the code sent to {phone}.
              {devOtp && (
                <>
                  <br />
                  <span style={{ color: "var(--x-muted)", fontSize: 12 }}>
                    (dev mode, no SMS gateway yet: your code is {devOtp})
                  </span>
                </>
              )}
            </p>
            <input
              placeholder="6-digit code"
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && verify()}
            />
            <input
              placeholder="display name (new numbers only)"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <button onClick={verify} disabled={busy}>
              Verify
            </button>
            <button onClick={() => setStage("phone")} disabled={busy}>
              Back
            </button>
          </>
        )}
        {stage === "secret" && (
          <>
            <p style={{ textAlign: "center", color: "var(--x-text-2)" }}>
              Enter your {mode === "pin" ? "PIN" : "password"} for {phone}.
            </p>
            <input
              type="password"
              inputMode={mode === "pin" ? "numeric" : "text"}
              autoFocus
              placeholder={mode === "pin" ? "PIN" : "Password"}
              value={secret}
              onChange={(e) => setSecret(mode === "pin" ? e.target.value.replace(/\D/g, "").slice(0, 8) : e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void signInWithSecret()}
            />
            <button onClick={() => void signInWithSecret()} disabled={busy || !secret}>
              Sign in
            </button>
            <button onClick={() => void sendCode()} disabled={busy} style={{ fontSize: 12 }}>
              Forgot it? Use a code instead
            </button>
            <button onClick={() => setStage("phone")} disabled={busy}>
              Back
            </button>
          </>
        )}
        {stage === "fingerprint" && (
          <>
            <p style={{ textAlign: "center", color: "var(--x-text-2)" }}>
              {busy ? "Confirm with Windows Hello (fingerprint, face or Windows PIN)…" : `Sign in to ${phone} with your fingerprint.`}
            </p>
            <button onClick={() => void useFingerprint()} disabled={busy}>
              👆 Use fingerprint
            </button>
            <button onClick={() => void sendCode()} disabled={busy} style={{ fontSize: 12 }}>
              Use a code instead
            </button>
            <button onClick={() => setStage("phone")} disabled={busy}>
              Back
            </button>
          </>
        )}
        {stage === "telegram-wait" && (
          <>
            <p style={{ textAlign: "center", color: "var(--x-text-2)" }}>
              Telegram is open. Tap <strong>Start</strong> in the bot chat to sign in to XMANDE.
            </p>
            <p style={{ textAlign: "center", color: "var(--x-muted)", fontSize: 12 }}>Waiting for confirmation from Telegram…</p>
            {telegramDeepLink && (
              <button
                onClick={() => void window.xone.openExternal(telegramDeepLink)}
                disabled={busy}
                style={{ fontSize: 12 }}
              >
                Reopen in Telegram
              </button>
            )}
            <button onClick={cancelTelegramLogin} disabled={busy}>
              Cancel
            </button>
          </>
        )}
        {stage === "telegram-username" && (
          <>
            <p style={{ textAlign: "center", color: "var(--x-text-2)" }}>
              Telegram account verified! Pick a display name for your new XMANDE account.
            </p>
            <input
              placeholder="username (e.g. la_ode_aman)"
              value={username}
              onChange={(e) => setUsername(e.target.value.replace(/\s+/g, "_").toLowerCase())}
              onKeyDown={(e) => e.key === "Enter" && finishTelegramLogin()}
            />
            <button onClick={finishTelegramLogin} disabled={busy || !username.trim()}>
              Finish
            </button>
            <button onClick={cancelTelegramLogin} disabled={busy}>
              Cancel
            </button>
          </>
        )}
        {error && <span style={{ color: "var(--x-danger)", textAlign: "center" }}>{error}</span>}
        {onCancel && (
          <button onClick={onCancel} disabled={busy} style={{ background: "transparent", border: "none", color: "var(--x-muted)" }}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
