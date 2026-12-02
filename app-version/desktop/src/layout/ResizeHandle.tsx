import { type PointerEvent as ReactPointerEvent, useState } from "react";

interface Props {
  /** Called with the pointer's clientX on every move while dragging. */
  onDrag: (clientX: number) => void;
  /** Double-click resets the size. */
  onReset?: () => void;
  /** Overlap the neighbours (e.g. sit on a sidebar's border) instead of taking layout width. */
  straddle?: boolean;
  title?: string;
}

/**
 * A vertical divider that can be dragged left/right. While dragging, a
 * full-window overlay keeps receiving pointer moves even over embedded
 * content (webviews, iframes) that would otherwise swallow them.
 */
export default function ResizeHandle({ onDrag, onReset, straddle, title }: Props) {
  const [dragging, setDragging] = useState(false);
  const [hover, setHover] = useState(false);

  function start(e: ReactPointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    setDragging(true);
    const move = (ev: PointerEvent) => onDrag(ev.clientX);
    const up = () => {
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const active = dragging || hover;
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        title={title}
        onPointerDown={start}
        onDoubleClick={onReset}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          width: straddle ? 8 : 12,
          margin: straddle ? "0 -4px" : 0,
          position: "relative",
          zIndex: straddle ? 30 : undefined,
          flexShrink: 0,
          alignSelf: "stretch",
          display: "flex",
          justifyContent: "center",
          cursor: "col-resize",
          touchAction: "none",
        }}
      >
        <div
          style={{
            width: 2,
            height: "100%",
            borderRadius: 1,
            background: active ? "#e95420" : "transparent",
            transition: "background 0.12s",
          }}
        />
      </div>
      {dragging && <div style={{ position: "fixed", inset: 0, zIndex: 9999, cursor: "col-resize" }} />}
    </>
  );
}
