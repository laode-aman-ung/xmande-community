/** App-wide UI requests from deep inside a view (no prop drilling): App.tsx listens. */

export const HIDE_SIDEBAR_EVENT = "xone:hide-sidebar";
export const OPEN_BROWSER_URL_EVENT = "xone:open-browser-url";
export const OPEN_APP_FILE_EVENT = "xone:open-app-file";

let pendingBrowserUrl: string | null = null;

/** Hide the left sidebar, e.g. when a document goes to Share View for screen sharing. */
export function requestHideSidebar(): void {
  window.dispatchEvent(new CustomEvent(HIDE_SIDEBAR_EVENT));
}

/** Open a URL in the App-In Browser tab. */
export function requestOpenBrowserUrl(url: string): void {
  pendingBrowserUrl = url;
  window.dispatchEvent(new CustomEvent(OPEN_BROWSER_URL_EVENT, { detail: { url } }));
}

export function takePendingBrowserUrl(): string | null {
  const next = pendingBrowserUrl;
  pendingBrowserUrl = null;
  return next;
}

/** Open a local file path in the appropriate App-In viewer (or external app for Office binary/XML formats). */
export function requestOpenAppFile(path: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_APP_FILE_EVENT, { detail: { path } }));
}
