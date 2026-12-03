/** The XMANDE account (xone_server): profile, phones and emails, and how the user signs in. */
import { type AuthSession, SERVER_BASE, type TokenResponse, parseJsonOrThrow, toSession } from "./api";

export type AuthMode = "otp" | "pin" | "password" | "fingerprint";

export interface Account {
  user_id: number;
  username: string;
  /** Phone 1: the sign-in number and the account's identity. */
  phone_number: string;
  display_name: string;
  /** Phone 2, 3… */
  extra_phones: string[];
  /** emails[0] is the main email. */
  emails: string[];
  auth_mode: AuthMode;
  fingerprint_devices: number;
}

const json = (body: unknown, token?: string): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
});

export async function loginStart(phone: string): Promise<{ registered: boolean; auth_mode: AuthMode }> {
  return parseJsonOrThrow(await fetch(`${SERVER_BASE}/auth/login-start`, json({ phone_number: phone })));
}

export async function loginWithSecret(phone: string, secret: string): Promise<AuthSession> {
  return toSession(await parseJsonOrThrow<TokenResponse>(await fetch(`${SERVER_BASE}/auth/login-secret`, json({ phone_number: phone, secret }))));
}

/** Fingerprint: Windows Hello first (inside deviceKeyUnlock), then this device's key. */
export async function loginWithFingerprint(phone: string): Promise<AuthSession> {
  const key = await window.xone.deviceKeyUnlock(phone);
  if (!key) throw new Error("Fingerprint not confirmed, or this PC isn't enrolled for this number.");
  return toSession(await parseJsonOrThrow<TokenResponse>(await fetch(`${SERVER_BASE}/auth/login-device`, json({ phone_number: phone, device_key: key }))));
}

export async function getAccount(token: string): Promise<Account> {
  return parseJsonOrThrow(await fetch(`${SERVER_BASE}/auth/account`, { headers: { Authorization: `Bearer ${token}` } }));
}

export async function updateAccount(token: string, changes: { display_name?: string; extra_phones?: string[]; emails?: string[] }): Promise<Account> {
  return parseJsonOrThrow(await fetch(`${SERVER_BASE}/auth/account`, { ...json(changes, token), method: "PATCH" }));
}

/** Switch the sign-in method. For fingerprint the returned key is stored on this PC, encrypted by Windows. */
export async function setAuthMode(
  token: string,
  phone: string,
  req: { mode: AuthMode; secret?: string; current_secret?: string; device_label?: string },
): Promise<AuthMode> {
  const res = await parseJsonOrThrow<{ auth_mode: AuthMode; device_key: string | null }>(await fetch(`${SERVER_BASE}/auth/auth-mode`, json(req, token)));
  if (res.device_key) await window.xone.deviceKeySave(phone, res.device_key);
  else await window.xone.deviceKeyClear?.(phone);
  return res.auth_mode;
}

export async function changeNumberRequest(token: string, newPhone: string): Promise<{ dev_otp: string | null }> {
  return parseJsonOrThrow(await fetch(`${SERVER_BASE}/auth/change-number/request`, json({ new_phone: newPhone }, token)));
}

export async function changeNumberVerify(token: string, newPhone: string, otp: string): Promise<Account> {
  return parseJsonOrThrow(await fetch(`${SERVER_BASE}/auth/change-number/verify`, json({ new_phone: newPhone, otp }, token)));
}

export const AUTH_MODES: { id: AuthMode; title: string; detail: string }[] = [
  { id: "otp", title: "Verification Code", detail: "6-digit code sent to your phone (like WhatsApp)" },
  { id: "pin", title: "PIN", detail: "4–8 digits" },
  { id: "password", title: "Password", detail: "At least 8 characters, letters and numbers" },
  { id: "fingerprint", title: "Fingerprint", detail: "Windows Hello on this PC (fingerprint, face, or Windows PIN)" },
];
