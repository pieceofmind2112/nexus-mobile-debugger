import { useEffect, useState } from "react";

/** Copies text to the clipboard and says whether it worked. */
export function CopyButton({ text, label = "copy", title, className = "" }: { text: () => string; label?: string; title?: string; className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => {
    if (state === "idle") return;
    const t = setTimeout(() => setState("idle"), 1500);
    return () => clearTimeout(t);
  }, [state]);
  return (
    <button
      type="button"
      title={title}
      className={`rounded px-1 text-[11px] text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 ${className}`}
      onClick={(e) => {
        e.stopPropagation();
        if (!navigator.clipboard) return setState("failed");
        navigator.clipboard.writeText(text()).then(
          () => setState("copied"),
          () => setState("failed"),
        );
      }}
    >
      {state === "copied" ? "copied ✓" : state === "failed" ? "copy failed" : label}
    </button>
  );
}
