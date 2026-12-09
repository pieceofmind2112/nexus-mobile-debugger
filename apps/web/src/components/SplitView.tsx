/**
 * A main area with a resizable side panel on the right (the Event Inspector).
 * Drag the divider, or focus it and use ←/→. The width is a UI preference,
 * kept in localStorage; below the lg breakpoint the panel stacks underneath.
 * `side` null (Milestone 16): no panel; the main area stays mounted, so its
 * scroll position survives opening and closing the panel.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { LAYOUT_KEY } from "../lib/storage-keys.ts";

const KEY = LAYOUT_KEY;
const MIN = 320;
const DEFAULT = 440;

export function loadWidth(name: string, fallback = DEFAULT): number {
  try {
    const v = (JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>)[name];
    return typeof v === "number" && Number.isFinite(v) ? Math.max(MIN, v) : fallback;
  } catch {
    return fallback;
  }
}

export function saveWidth(name: string, w: number) {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, unknown>;
    localStorage.setItem(KEY, JSON.stringify({ ...(typeof all === "object" && all ? all : {}), [name]: Math.round(w) }));
  } catch {
    // Storage unavailable: the width is a convenience only.
  }
}

/** `minMain`: the room the main area keeps (360 px unless a page asks for more). */
export function clampWidth(w: number, containerWidth: number, minMain = 360): number {
  const max = Math.max(MIN, containerWidth - minMain);
  return Math.min(max, Math.max(MIN, w));
}

export function SplitView({
  main,
  side,
  name,
  sideLabel,
  defaultWidth = DEFAULT,
  minMain = 360,
}: {
  main: ReactNode;
  side: ReactNode | null;
  name: string;
  sideLabel: string;
  /** The panel's width until the user resizes it. */
  defaultWidth?: number;
  /** The main area's least width. */
  minMain?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => loadWidth(name, defaultWidth));
  const drag = useRef<{ startX: number; startW: number } | null>(null);

  const apply = useCallback(
    (w: number) => {
      const c = clampWidth(w, box.current?.clientWidth ?? 1200, minMain);
      setWidth(c);
      return c;
    },
    [minMain],
  );

  useEffect(() => {
    const onResize = () => setWidth((w) => clampWidth(w, box.current?.clientWidth ?? 1200, minMain));
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [minMain]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { startX: e.clientX, startW: width };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) apply(drag.current.startW + (drag.current.startX - e.clientX));
  };
  const onPointerUp = () => {
    if (drag.current) saveWidth(name, width);
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 80 : 20;
    if (e.key === "ArrowLeft") saveWidth(name, apply(width + step));
    else if (e.key === "ArrowRight") saveWidth(name, apply(width - step));
    else return;
    e.preventDefault();
  };

  return (
    <div ref={box} className="flex h-full min-h-0 flex-col lg:flex-row">
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">{main}</div>
      {side !== null && (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={`Resize ${sideLabel}`}
            aria-valuenow={Math.round(width)}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onKeyDown={onKeyDown}
            title="Drag to resize (or focus and use ← →)"
            className="hidden w-1.5 shrink-0 cursor-col-resize border-x border-line bg-soft hover:bg-accent lg:block"
          />
          <aside
            aria-label={sideLabel}
            style={{ "--side-w": `${width}px` } as CSSProperties}
            className="nx-scroll h-2/5 shrink-0 overflow-y-auto border-t border-line bg-surface lg:h-auto lg:w-[var(--side-w)] lg:border-t-0"
          >
            {side}
          </aside>
        </>
      )}
    </div>
  );
}
