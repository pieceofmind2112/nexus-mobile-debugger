/**
 * Fixed-row-height windowing: only the rows in view (plus overscan) are in
 * the DOM, so thousands of events cost the same as a screenful. When rows are
 * inserted above the viewport while the user is scrolled down, the scroll
 * position is adjusted so the rows they are looking at do not move.
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

interface Props {
  ids: readonly string[];
  rowHeight: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
  renderRow: (id: string, selected: boolean) => ReactNode;
  label: string;
  overscan?: number;
}

export function VirtualList({ ids, rowHeight, selectedId, onSelect, renderRow, label, overscan = 12 }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  const anchor = useRef<{ id: string; offset: number } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    setHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  // Keep the first visible row in place when rows are added above it.
  useLayoutEffect(() => {
    const el = ref.current;
    const a = anchor.current;
    if (!el || !a || el.scrollTop === 0) return;
    const idx = ids.indexOf(a.id);
    if (idx < 0) return;
    const target = idx * rowHeight + a.offset;
    if (Math.abs(target - el.scrollTop) >= 1) {
      el.scrollTop = target;
      setScrollTop(target);
    }
  }, [ids, rowHeight]);

  // An outside selection (Needs attention, the inspector's related events) scrolls its row into view.
  // Only on a new selection, not on every arriving event.
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !selectedId || revealed.current === selectedId) return;
    const i = ids.indexOf(selectedId);
    if (i < 0) return;
    revealed.current = selectedId;
    const top = i * rowHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
  }, [selectedId, ids, rowHeight]);

  const onScroll = () => {
    const el = ref.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    const i = Math.floor(el.scrollTop / rowHeight);
    anchor.current = el.scrollTop > 0 && ids[i] ? { id: ids[i], offset: el.scrollTop - i * rowHeight } : null;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    if (ids.length === 0) return;
    const cur = selectedId ? ids.indexOf(selectedId) : -1;
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? ids.length - 1 : e.key === "ArrowDown" ? Math.min(ids.length - 1, cur + 1) : Math.max(0, cur < 0 ? 0 : cur - 1);
    onSelect(ids[next]);
    const el = ref.current;
    if (el) {
      const top = next * rowHeight;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
    }
  };

  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(ids.length, Math.ceil((scrollTop + height) / rowHeight) + overscan);
  const rows = [];
  for (let i = first; i < last; i++) {
    const id = ids[i];
    rows.push(
      <div
        key={id}
        role="option"
        aria-selected={id === selectedId}
        onClick={() => onSelect(id)}
        style={{ position: "absolute", top: i * rowHeight, left: 0, right: 0, height: rowHeight }}
      >
        {renderRow(id, id === selectedId)}
      </div>,
    );
  }

  return (
    <div ref={ref} onScroll={onScroll} onKeyDown={onKeyDown} tabIndex={0} role="listbox" aria-label={label} className="nx-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain focus-visible:outline-offset-[-2px]">
      <div style={{ height: ids.length * rowHeight, position: "relative" }}>{rows}</div>
    </div>
  );
}
