/**
 * Milestone 17: "Test a sequence…" on the Session Timeline and on each saved
 * run. Lists the app's sequences (read when the menu opens) and opens the
 * chosen one tested on this session, or offers a new sequence for the app.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { href } from "../../app/route.ts";
import { Badge, Button } from "../../components/ui.tsx";
import { useSequences } from "./useSequences.ts";

export function TestSequenceMenu({ app, sessionId, size = "sm" }: { app: string; sessionId: string; size?: "sm" | "md" }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      box.current?.querySelector<HTMLElement>("[aria-haspopup=menu]")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <Button
        size={size}
        icon="order"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title="Test this capture against one of the app's sequences"
        onClick={() => setOpen((o) => !o)}
      >
        Test a sequence…
      </Button>
      {open && <Menu id={menuId} app={app} sessionId={sessionId} close={() => setOpen(false)} box={box} />}
    </div>
  );
}

function Menu({ id, app, sessionId, close, box }: { id: string; app: string; sessionId: string; close: () => void; box: React.RefObject<HTMLDivElement | null> }) {
  const list = useSequences(app);
  const count = list.state === "ok" ? list.data.length : -1;
  // The first item gets the focus once the list is read, as a menu does.
  useEffect(() => {
    if (count >= 0) box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
  }, [count, box]);
  const onMenuKey = (e: ReactKeyboardEvent<HTMLUListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(box.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
  };
  const item = "flex flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left hover:bg-hover focus:bg-hover focus:outline-none";
  return (
    <ul
      id={id}
      role="menu"
      aria-label="Test a sequence"
      onKeyDown={onMenuKey}
      className="absolute right-0 z-20 mt-1 flex max-h-[320px] w-[320px] max-w-[calc(100vw-40px)] flex-col overflow-y-auto rounded-[10px] border border-line bg-surface p-1 shadow-pop"
    >
      {list.state === "loading" && <li className="px-2.5 py-1.5 text-[12.5px] text-muted">Loading…</li>}
      {list.state === "error" && <li className="px-2.5 py-1.5 text-[12.5px] text-error">{list.message}</li>}
      {list.state === "ok" &&
        list.data.map((s) => (
          <li key={s.id} role="none">
            <a role="menuitem" href={href.sequence(s.id, sessionId)} onClick={close} className={item}>
              <span className="flex items-center gap-2 text-[13px] font-semibold break-all text-ink">
                {s.sequence.name}
                <Badge tone={s.sequence.strict ? "info" : "neutral"}>{s.sequence.strict ? "strict" : "order only"}</Badge>
              </span>
              <span className="text-[11.5px] text-muted">
                {s.sequence.steps.length} step{s.sequence.steps.length === 1 ? "" : "s"}
              </span>
            </a>
          </li>
        ))}
      {list.state === "ok" && (
        <li role="none" className={list.data.length > 0 ? "mt-1 border-t border-line pt-1" : ""}>
          <a role="menuitem" href={href.newSequence(app)} onClick={close} className={item}>
            <span className="text-[13px] font-semibold text-accent-ink">New sequence for this app</span>
            {list.data.length === 0 && <span className="text-[11.5px] text-muted">This app has no sequence yet.</span>}
          </a>
        </li>
      )}
    </ul>
  );
}
