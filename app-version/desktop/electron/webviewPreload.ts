/**
 * The only script XMANDE adds to pages in the Browser app (arbitrary websites). It exposes
 * nothing to the page — no window.xone, no agent-core token, no Node.
 *
 * Its one job: turn off passkeys / WebAuthn. In Electron every passkey request lands on a
 * full "Windows Security — choose a passkey" dialog (Chrome shows a quiet suggestion
 * instead), which popped up while merely typing an email into Google's sign-in. With
 * PublicKeyCredential gone, sites see a browser without passkey support and go straight to
 * their password flow. Trade-off: an account that can only sign in with a passkey or a
 * hardware security key can't sign in here.
 */
import { webFrame } from "electron";

const PATCH = `(() => {
  try { delete window.PublicKeyCredential; } catch {}
  if ("PublicKeyCredential" in window) {
    Object.defineProperty(window, "PublicKeyCredential", { value: undefined, configurable: true, writable: true });
  }
  const creds = navigator.credentials;
  if (!creds) return;
  const refuse = () => Promise.reject(new DOMException("Passkeys are turned off in the XMANDE Browser.", "NotSupportedError"));
  for (const method of ["get", "create"]) {
    const original = creds[method];
    if (typeof original !== "function") continue;
    const bound = original.bind(creds);
    creds[method] = (options) => (options && options.publicKey ? refuse() : bound(options));
  }
})();`;

void webFrame.executeJavaScript(PATCH);
