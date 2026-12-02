/** Small original flat icons for the Quick Access shortcuts (generic shapes, not any OS's actual assets). */

export function XoneIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <rect x="1" y="1" width="14" height="14" rx="3.4" fill="#007AFF" />
      <path
        d="M5 5l6 6M11 5l-6 6"
        stroke="#FFFFFF"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function DesktopIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <rect x="1" y="2" width="14" height="9" rx="1.2" fill="#3C9CE8" />
      <rect x="2.4" y="3.2" width="11.2" height="6.6" rx="0.4" fill="#BEE0FA" />
      <rect x="6.5" y="11.5" width="3" height="1.4" fill="#2E86D6" />
      <rect x="4.5" y="13" width="7" height="1.2" rx="0.6" fill="#2E86D6" />
    </svg>
  );
}

export function DownloadsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <path d="M8 1.5v7.4" stroke="#36B37E" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M4.6 6.4 8 9.8l3.4-3.4" stroke="#36B37E" strokeWidth="1.8" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="2" y="12" width="12" height="2.2" rx="1.1" fill="#36B37E" />
    </svg>
  );
}

export function DocumentsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <rect x="2.5" y="1.5" width="10" height="12" rx="1" fill="#E8DFC8" />
      <rect x="4.2" y="4" width="6.6" height="1" fill="#A89A6E" />
      <rect x="4.2" y="6.2" width="6.6" height="1" fill="#A89A6E" />
      <rect x="4.2" y="8.4" width="4.6" height="1" fill="#A89A6E" />
    </svg>
  );
}

export function PicturesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <rect x="1" y="2" width="14" height="11" rx="1.2" fill="#2E86D6" />
      <circle cx="5" cy="6" r="1.6" fill="#FFD166" />
      <path d="M1 12 6 7.5 9.5 10.5 12 8 15 11v2a1.2 1.2 0 0 1-1.2 1.2H2.2A1.2 1.2 0 0 1 1 13Z" fill="#BEE0FA" />
    </svg>
  );
}

export function MusicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <circle cx="8" cy="8" r="7" fill="#F2994A" />
      <path
        d="M10.5 4.5v4.9a1.9 1.9 0 1 0 .9 1.6V6.4l-3 .8v3.2a1.9 1.9 0 1 0 .9 1.6V5.6Z"
        fill="#FFF3E6"
      />
    </svg>
  );
}

export function VideosIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16">
      <rect x="1" y="2" width="14" height="12" rx="2.4" fill="#8E5CD9" />
      <path d="M6.3 5.3 11 8l-4.7 2.7Z" fill="#F3EBFF" />
    </svg>
  );
}

/** Quick Access's own icon: Windows Explorer's blue star. */
export function QuickAccessIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" style={{ flexShrink: 0 }} aria-hidden="true">
      <path
        d="M8 1.2l1.95 4.1 4.5.55-3.32 3.1.86 4.45L8 11.2l-3.99 2.2.86-4.45L1.55 5.85l4.5-.55z"
        fill="#3C9CE8"
        stroke="#2E86D6"
        strokeWidth="0.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}
