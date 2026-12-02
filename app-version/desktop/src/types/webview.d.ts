import type { DetailedHTMLProps, HTMLAttributes } from "react";

/** The subset of Electron's <webview> element the Browser app uses. */
export interface WebviewElement extends HTMLElement {
  src: string;
  goBack(): void;
  goForward(): void;
  reload(): void;
  loadURL(url: string): Promise<void>;
  isLoading(): boolean;
  getURL(): string;
  getTitle(): string;
  executeJavaScript<T = unknown>(code: string, userGesture?: boolean): Promise<T>;
}

declare global {
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<HTMLAttributes<WebviewElement>, WebviewElement> & {
        src?: string;
        partition?: string;
      };
    }
  }
}
