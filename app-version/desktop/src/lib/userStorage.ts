/** localStorage kept apart per XMANDE user, for small personal data with no backend of its
 * own (calendar events, alarms, the timer, the briefing's home city). Everyone signing in
 * to XMANDE on this machine shares one browser profile, so a plain key would show one
 * user's calendar to the next.
 *
 * Signed out, nothing is read or written. Data saved under the old shared key, from
 * before this existed, moves to whichever user reads it first, and then the shared key
 * is gone — on a machine with one XMANDE user that's simply their data. */

let storageUserId: number | null = null;

/** Called by App on every render with the signed-in user, before any app reads its data. */
export function setStorageUser(userId: number | null): void {
  storageUserId = userId;
}

function keyFor(base: string): string | null {
  return storageUserId === null ? null : `${base}.u${storageUserId}`;
}

export function getUserItem(base: string): string | null {
  const key = keyFor(base);
  if (key === null) return null;
  const own = localStorage.getItem(key);
  if (own !== null) return own;
  const legacy = localStorage.getItem(base);
  if (legacy === null) return null;
  localStorage.setItem(key, legacy);
  localStorage.removeItem(base);
  return legacy;
}

export function setUserItem(base: string, value: string): void {
  const key = keyFor(base);
  if (key !== null) localStorage.setItem(key, value);
}

export function removeUserItem(base: string): void {
  const key = keyFor(base);
  if (key !== null) localStorage.removeItem(key);
}
