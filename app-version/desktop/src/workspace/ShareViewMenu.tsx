/**
 * "Share View" for the document viewers (Markdown, PDF, Slides): where the Out-View goes —
 *
 * - Out-View: a separate window to share in Zoom / Meet / Teams;
 * - Display #2: full screen on the second monitor or projector;
 * - Chromecast / TV: the same Out-View on a Chromecast or Google TV.
 *
 * External screens only ever show the Out-View, and it follows the viewer (lib/shareView.ts).
 * Every choice hides the sidebar, so the presenter's window is just the document.
 */
import { type CSSProperties, useEffect, useId, useRef, useState } from "react";
import { type CastDevice, type CastStatus, castStatus, listCastDevices, errorText, stopCast } from "../lib/castApi";
import {
  MAX_OUTVIEW_SLOTS,
  type OutViewLayout,
  type OutViewSlot,
  SHARE_REQUEST_EVENT,
  type ShareTarget,
  addOutViewSlot,
  clearOutViewSlots,
  getBrowserShareUrl,
  getOutViewLayout,
  getOutViewSlots,
  isOutViewWindowActive,
  openOutView,
  outViewCastStopped,
  outViewMiracastStopped,
  refreshActiveOutView,
  removeOutViewSlot,
  setOutViewLayout,
  stopBrowserShare,
  stopOutViewWindow,
  subscribeOutViewSlots,
  takeShareRequest,
} from "../lib/shareView";
import { requestHideSidebar } from "../lib/uiEvents";

const panel: CSSProperties = {
  position: "absolute",
  top: "calc(100% + 6px)",
  zIndex: 50,
  width: 330,
  background: "var(--x-l3)",
  border: "1px solid var(--x-border-strong)",
  borderRadius: 12,
  boxShadow: "var(--x-shadow-pop)",
  padding: 8,
  color: "var(--x-text)",
};
const item: CSSProperties = {
  display: "flex",
  gap: 10,
  alignItems: "center",
  width: "100%",
  textAlign: "left",
  background: "transparent",
  border: "none",
  color: "var(--x-text)",
  borderRadius: 8,
  padding: "8px 10px",
  cursor: "pointer",
};

function Choice({ icon, title, detail, disabled, onClick }: { icon: string; title: string; detail: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" style={{ ...item, opacity: disabled ? 0.45 : 1, cursor: disabled ? "default" : "pointer" }} disabled={disabled} onClick={onClick}>
      <span style={{ fontSize: 20 }}>{icon}</span>
      <span>
        <span style={{ display: "block", fontSize: 13, fontWeight: 600 }}>{title}</span>
        <span style={{ display: "block", fontSize: 11, color: "var(--x-text-2)" }}>{detail}</span>
      </span>
    </button>
  );
}

export default function ShareViewMenu({
  getOutView,
  onStarted,
  disabled,
  path,
  iconOnly = false,
  slotId,
}: {
  /** The file this viewer shows: a share the Assistant asked for (cast_to_tv) starts by itself. */
  path?: string | null;
  /** The viewer's Out-View page, built when a target is chosen. */
  getOutView: () => { title: string; html: string };
  /** Called once the Out-View is showing: the viewer goes full view and shows the line. */
  onStarted: (statusLine: string) => void;
  disabled?: boolean;
  iconOnly?: boolean;
  /** Unique slot identifier for multi-tab Split/Grid Out-View. */
  slotId?: string;
}) {
  const fallbackId = useId();
  const effectiveSlotId = slotId ?? fallbackId;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "tvs" | "miracast">("menu");
  const [displays, setDisplays] = useState(1);
  const [devices, setDevices] = useState<CastDevice[] | null>(null);
  const [miracastDevices, setMiracastDevices] = useState<{ id: string; name: string; kind: "miracast" | "dlna" }[] | null>(null);
  const [castingSessions, setCastingSessions] = useState<CastStatus[]>([]);
  const [miracastActive, setMiracastActive] = useState<{ active: boolean; deviceName?: string; title?: string } | null>(null);
  const [windowActive, setWindowActive] = useState(() => isOutViewWindowActive("window"));
  const [display2Active, setDisplay2Active] = useState(() => isOutViewWindowActive("display2"));
  const [browserUrl, setBrowserUrl] = useState(() => getBrowserShareUrl());
  const [slots, setSlots] = useState<OutViewSlot[]>(() => getOutViewSlots());
  const [layout, setLayout] = useState<OutViewLayout>(() => getOutViewLayout());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [alignLeft, setAlignLeft] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);

  // The Out-View source (`getOutView`) is registered by the viewer itself via `useShareSlot`,
  // tied to the viewer's own lifetime — not here. This menu's own JSX can unmount and remount
  // (e.g. a viewer's Full View branch may render a fresh instance of it) without that dropping
  // the tab out of `outViewSlots`.
  useEffect(() => {
    const unsubSlots = subscribeOutViewSlots(() => {
      setSlots(getOutViewSlots());
      setLayout(getOutViewLayout());
      setWindowActive(isOutViewWindowActive("window"));
      setDisplay2Active(isOutViewWindowActive("display2"));
      setBrowserUrl(getBrowserShareUrl());
    });
    return unsubSlots;
  }, []);

  // The TV/receiver can drop a Miracast link after `show()` already closed this panel on
  // success, so this has to keep listening regardless of `open` or the reason never reaches
  // anyone and the connection just appears to vanish with no explanation.
  useEffect(() => {
    const unsubMiracast = window.xone.onMiracastStopped?.((reason) => {
      outViewMiracastStopped();
      setMiracastActive(null);
      if (reason) {
        setError(reason);
        setOpen(true);
        setView("menu");
      }
    });
    return () => unsubMiracast?.();
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const refreshDisplays = () => {
      void window.xone
        .countDisplays?.()
        .then(setDisplays)
        .catch(() => setDisplays(1));
    };
    const unsubDisplays = window.xone.onDisplaysChanged?.(setDisplays);
    document.addEventListener("mousedown", close);
    window.addEventListener("focus", refreshDisplays);
    return () => {
      unsubDisplays?.();
      document.removeEventListener("mousedown", close);
      window.removeEventListener("focus", refreshDisplays);
    };
  }, [open]);

  function toggle() {
    if (open) return setOpen(false);
    // Open towards the side with room: right-aligned unless the button sits near the left edge.
    setAlignLeft((ref.current?.getBoundingClientRect().right ?? 400) < 360);
    setOpen(true);
    setError(null);
    setView("menu");
    setWindowActive(isOutViewWindowActive("window"));
    setDisplay2Active(isOutViewWindowActive("display2"));
    setBrowserUrl(getBrowserShareUrl());
    void window.xone
      .countDisplays?.()
      .then(setDisplays)
      .catch(() => setDisplays(1));
    void castStatus()
      .then((s) => {
        const list = (s.sessions && s.sessions.length > 0 ? s.sessions : s.active ? [s] : []).filter(
          (item) => item.kind === "outview" && item.device?.uuid !== "browser",
        );
        setCastingSessions(list);
      })
      .catch(() => setCastingSessions([]));
    void window.xone
      .miracastStatus?.()
      .then((s) => setMiracastActive(s.active ? s : null))
      .catch(() => setMiracastActive(null));
  }

  async function show(target: ShareTarget, device?: string, deviceId?: string) {
    setBusy(true);
    setError(null);
    try {
      const { title, html } = getOutView();
      const line = await openOutView(target, title, html, device, deviceId, {
        slotId: effectiveSlotId,
      });
      requestHideSidebar();
      onStarted(line);
      // Keep the menu open for "browser": that's the one target whose whole point is the link
      // this just surfaced below, which the person still needs to copy or scan.
      if (target !== "browser") setOpen(false);
    } catch (err) {
      setError(errorText(err));
      setOpen(true); // show why, also when the Assistant started it
      setView("menu");
    } finally {
      setBusy(false);
    }
  }

  // The Assistant asked to show this file on a TV: start as soon as the viewer has it loaded.
  const showRef = useRef(show);
  showRef.current = show;
  useEffect(() => {
    if (disabled || !path) return;
    const check = () => {
      const req = takeShareRequest(path);
      if (req) void showRef.current(req.target, req.device);
    };
    check();
    window.addEventListener(SHARE_REQUEST_EVENT, check);
    return () => window.removeEventListener(SHARE_REQUEST_EVENT, check);
  }, [disabled, path]);

  async function chooseMiracast() {
    setView("miracast");
    setMiracastDevices(null);
    setError(null);
    try {
      const found = await window.xone.miracastDiscover?.(4000);
      setMiracastDevices(Array.isArray(found) ? found : []);
    } catch (err) {
      setMiracastDevices([]);
      setError(errorText(err));
    }
  }

  /** Always list the TVs and let the user pick, even when there's only one. */
  async function chooseTv(refresh = false) {
    setView("tvs");
    setDevices(null);
    setError(null);
    try {
      const found = await listCastDevices(refresh);
      setDevices(Array.isArray(found) ? found : []);
    } catch (err) {
      setDevices([]);
      setError(errorText(err));
    }
  }

  return (
    <span ref={ref} style={{ position: "relative", display: "inline-block" }}>
      <button
        onClick={toggle}
        disabled={disabled}
        title="Share View: Out-View, External Display, or TV"
        aria-label="Share View"
        style={iconOnly ? { display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 3, padding: "6px 8px" } : undefined}
      >
        {iconOnly ? (
          <>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 16.1A5 5 0 0 1 5.9 20M2 12.05A9 9 0 0 1 9.95 20M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6" />
              <line x1="2" y1="20" x2="2.01" y2="20" />
            </svg>
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </>
        ) : (
          "Share View ▾"
        )}
      </button>
      {open && (
        <div style={{ ...panel, ...(alignLeft ? { left: 0 } : { right: 0 }) }}>
          {windowActive && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px 8px", borderBottom: "1px solid var(--x-border-strong)", marginBottom: 4, fontSize: 12 }}>
              <span style={{ flex: 1 }}>🪟 Out-View window is open</span>
              <button
                type="button"
                style={{ background: "#c5221f", color: "#fff", border: "none", borderRadius: 8, padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
                onClick={() => void stopOutViewWindow("window").catch((err) => setError(errorText(err)))}
              >
                ■ Stop
              </button>
            </div>
          )}
          {display2Active && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px 8px", borderBottom: "1px solid var(--x-border-strong)", marginBottom: 4, fontSize: 12 }}>
              <span style={{ flex: 1 }}>🖥 External Display #2 is open</span>
              <button
                type="button"
                style={{ background: "#c5221f", color: "#fff", border: "none", borderRadius: 8, padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
                onClick={() => void stopOutViewWindow("display2").catch((err) => setError(errorText(err)))}
              >
                ■ Stop
              </button>
            </div>
          )}
          {browserUrl && (
            <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "6px 10px 8px", borderBottom: "1px solid var(--x-border-strong)", marginBottom: 4, fontSize: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ flex: 1 }}>🌐 Open in Browser is on</span>
                <button
                  type="button"
                  style={{ background: "#c5221f", color: "#fff", border: "none", borderRadius: 8, padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
                  onClick={() => void stopBrowserShare().catch((err) => setError(errorText(err)))}
                >
                  ■ Stop
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <input
                  type="text"
                  readOnly
                  value={browserUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  style={{ flex: 1, minWidth: 0, background: "var(--x-l4)", color: "var(--x-text)", border: "1px solid var(--x-border)", borderRadius: 6, padding: "4px 6px", fontSize: 11 }}
                />
                <button
                  type="button"
                  style={{ ...item, width: "auto", padding: "4px 8px", fontSize: 11, background: "var(--x-l4)" }}
                  onClick={() => void navigator.clipboard.writeText(browserUrl).catch(() => undefined)}
                >
                  Copy
                </button>
              </div>
            </div>
          )}
          {castingSessions.map((cs) => (
            <div key={cs.device?.uuid ?? cs.device?.name ?? "tv"} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px 8px", borderBottom: "1px solid var(--x-border-strong)", marginBottom: 4, fontSize: 12 }}>
              <span style={{ flex: 1 }}>
                📺 On <strong>{cs.device?.name}</strong>: {cs.title}
              </span>
              <button
                type="button"
                style={{ background: "#c5221f", color: "#fff", border: "none", borderRadius: 8, padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
                onClick={() => {
                  const devName = cs.device?.name;
                  void stopCast(devName)
                    .then(() => {
                      outViewCastStopped(devName);
                      setCastingSessions((prev) => prev.filter((x) => x.device?.name !== devName));
                    })
                    .catch((err) => setError(errorText(err)));
                }}
              >
                ■ Stop
              </button>
            </div>
          ))}
          {miracastActive && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 10px 8px", borderBottom: "1px solid var(--x-border-strong)", marginBottom: 4, fontSize: 12 }}>
              <span style={{ flex: 1 }}>
                📡 On <strong>{miracastActive.deviceName}</strong>: {miracastActive.title}
              </span>
              <button
                type="button"
                style={{ background: "#c5221f", color: "#fff", border: "none", borderRadius: 8, padding: "4px 10px", fontSize: 12, cursor: "pointer" }}
                onClick={() =>
                  void window.xone
                    .miracastStop?.()
                    .then(() => {
                      outViewMiracastStopped();
                      setMiracastActive(null);
                    })
                    .catch((err) => setError(errorText(err)))
                }
              >
                ■ Stop
              </button>
            </div>
          )}
          {view === "menu" ? (
            <>
              <div
                style={{
                  padding: "6px 8px 8px",
                  marginBottom: 4,
                  borderBottom: "1px solid var(--x-border)",
                  display: "flex",
                  flexDirection: "column",
                  gap: 6,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 11, color: "var(--x-text-2)" }}>
                  <span style={{ fontWeight: 600 }}>
                    Multi-Tab Out-View ({slots.length}/{MAX_OUTVIEW_SLOTS})
                  </span>
                  {slots.length > 0 && (
                    <button
                      type="button"
                      style={{ background: "transparent", border: "none", color: "var(--x-muted)", fontSize: 11, cursor: "pointer", padding: "1px 4px" }}
                      onClick={() => clearOutViewSlots()}
                    >
                      Reset
                    </button>
                  )}
                </div>
                {slots.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                    {slots.map((s, idx) => (
                      <span
                        key={s.slotId}
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 4,
                          padding: "2px 6px",
                          borderRadius: 6,
                          fontSize: 11,
                          background: s.slotId === effectiveSlotId ? "var(--x-accent-soft)" : "var(--x-l4)",
                          color: "var(--x-text)",
                          maxWidth: 145,
                        }}
                      >
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {idx + 1}. {s.title}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            removeOutViewSlot(s.slotId);
                            void refreshActiveOutView();
                          }}
                          style={{ background: "transparent", border: "none", color: "var(--x-muted)", cursor: "pointer", padding: 0, fontSize: 11 }}
                          title="Remove from Out-View"
                        >
                          ✕
                        </button>
                      </span>
                    ))}
                  </div>
                )}
                {!slots.some((s) => s.slotId === effectiveSlotId) && slots.length < MAX_OUTVIEW_SLOTS && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (addOutViewSlot(effectiveSlotId)) {
                        void refreshActiveOutView();
                      }
                    }}
                    style={{
                      width: "100%",
                      textAlign: "center",
                      padding: "5px 8px",
                      borderRadius: 7,
                      border: "1px dashed var(--x-border-strong)",
                      background: "var(--x-hover-bg)",
                      color: "var(--x-text)",
                      fontSize: 11.5,
                      fontWeight: 500,
                      cursor: "pointer",
                    }}
                  >
                    + Add This Tab to Out-View ({slots.length}/{MAX_OUTVIEW_SLOTS})
                  </button>
                )}
                {slots.length >= 2 && (
                  <div style={{ display: "flex", gap: 4 }}>
                    {(
                      [
                        ["auto", "Auto"],
                        ["split-h", "Split ↔"],
                        ["split-v", "Stack ↕"],
                        ["grid", "Grid ⊞"],
                      ] as const
                    ).map(([mode, label]) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => {
                          setOutViewLayout(mode);
                          void refreshActiveOutView();
                        }}
                        style={{
                          flex: 1,
                          padding: "3px 4px",
                          borderRadius: 6,
                          border: "1px solid var(--x-border)",
                          background: layout === mode ? "var(--x-accent)" : "var(--x-l4)",
                          color: layout === mode ? "#fff" : "var(--x-text-2)",
                          fontSize: 10.5,
                          fontWeight: 600,
                          cursor: "pointer",
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <Choice
                icon="🪟"
                title={slots.length >= 2 ? `Out-View (${slots.length} Tabs)` : "Out-View"}
                detail={slots.length >= 2 ? `Share ${slots.length} tabs in Split / Grid window` : "A separate window to share in Zoom, Meet or Teams"}
                disabled={busy}
                onClick={() => void show("window")}
              />
              <Choice
                icon="🖥"
                title={slots.length >= 2 ? `External Display #2 (${slots.length} Tabs)` : "External Display #2"}
                detail={
                  displays > 1
                    ? slots.length >= 2
                      ? `Full screen ${slots.length} tabs on monitor #2 / HDMI`
                      : "Full screen on the second monitor or projector"
                    : "Open Display #2 window (connect monitor #2 for full screen)"
                }
                disabled={busy}
                onClick={() => void show("display2")}
              />
              <Choice
                icon="📡"
                title="Wireless Display (Miracast)"
                detail="Stream Out-View directly to a Miracast / Wireless Display"
                disabled={busy}
                onClick={() => void chooseMiracast()}
              />
              <Choice icon="📺" title="Chromecast / TV" detail="The Out-View on a Chromecast or Google TV" disabled={busy} onClick={() => void chooseTv()} />
              <Choice
                icon="🌐"
                title={slots.length >= 2 ? `Open in Browser (${slots.length} Tabs)` : "Open in Browser"}
                detail="A link anyone on this network can open in Chrome — no TV or device needed"
                disabled={busy || Boolean(browserUrl)}
                onClick={() => void show("browser")}
              />
            </>
          ) : view === "miracast" ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 4 }}>
              {busy ? (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>Connecting &amp; streaming Out-View…</div>
              ) : miracastDevices === null ? (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>Looking for Wireless Displays (Miracast)…</div>
              ) : miracastDevices.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>No Miracast / Wireless Display found nearby. Make sure Wi-Fi is on and the display is discoverable.</div>
              ) : (
                <>
                  <span style={{ fontSize: 12 }}>Stream Out-View to:</span>
                  {miracastDevices.map((d) => (
                    <button key={d.id} type="button" style={{ ...item, background: "var(--x-l4)" }} onClick={() => void show("miracast", d.name, d.id)}>
                      📡 {d.name} <span style={{ color: "var(--x-text-2)" }}>({d.kind === "miracast" ? "Miracast" : "DLNA"})</span>
                    </button>
                  ))}
                </>
              )}
              <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <button type="button" style={{ ...item, width: "auto", padding: "4px 6px", fontSize: 12, color: "var(--x-text-2)" }} onClick={() => setView("menu")}>
                  ‹ Back
                </button>
                <button
                  type="button"
                  style={{ ...item, width: "auto", padding: "4px 6px", fontSize: 12, color: "var(--x-text-2)" }}
                  disabled={busy || miracastDevices === null}
                  onClick={() => void chooseMiracast()}
                >
                  ↻ Look again
                </button>
              </span>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6, padding: 4 }}>
              {busy ? (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>Starting on the TV…</div>
              ) : devices === null ? (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>Looking for TVs…</div>
              ) : devices.length === 0 ? (
                <div style={{ fontSize: 12, color: "var(--x-text-2)" }}>No Chromecast or Google TV found. It must be on, on the same Wi-Fi as this PC.</div>
              ) : (
                <>
                  <span style={{ fontSize: 12 }}>Show the Out-View on:</span>
                  {devices.map((d) => (
                    <button key={d.uuid} type="button" style={{ ...item, background: "var(--x-l4)" }} onClick={() => void show("cast", d.name)}>
                      📺 {d.name} {d.model && <span style={{ color: "var(--x-text-2)" }}>({d.model})</span>}
                    </button>
                  ))}
                </>
              )}
              <span style={{ display: "flex", justifyContent: "space-between" }}>
                <button type="button" style={{ ...item, width: "auto", padding: "4px 6px", fontSize: 12, color: "var(--x-text-2)" }} onClick={() => setView("menu")}>
                  ‹ Back
                </button>
                <button
                  type="button"
                  style={{ ...item, width: "auto", padding: "4px 6px", fontSize: 12, color: "var(--x-text-2)" }}
                  disabled={busy || devices === null}
                  onClick={() => void chooseTv(true)}
                >
                  ↻ Look again
                </button>
              </span>
            </div>
          )}
          {error && <div style={{ fontSize: 12, color: "var(--x-danger)", padding: 4 }}>{error}</div>}
        </div>
      )}
    </span>
  );
}
