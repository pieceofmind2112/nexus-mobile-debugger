/** Small presentational pieces. Everything renders values as text. */
import type { ButtonHTMLAttributes, ReactNode } from "react";

type Tone = "neutral" | "ok" | "warn" | "error" | "info" | "live";

const toneClasses: Record<Tone, string> = {
  neutral: "border-neutral-700 bg-neutral-800/60 text-neutral-300",
  ok: "border-emerald-700/60 bg-emerald-950/50 text-emerald-300",
  warn: "border-amber-700/60 bg-amber-950/40 text-amber-300",
  error: "border-red-700/60 bg-red-950/40 text-red-300",
  info: "border-sky-800/60 bg-sky-950/40 text-sky-300",
  live: "border-emerald-600 bg-emerald-900/40 text-emerald-200",
};

export function Badge({ tone = "neutral", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-[11px] font-medium whitespace-nowrap ${toneClasses[tone]}`}>
      {tone === "live" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" aria-hidden />}
      {children}
    </span>
  );
}

type ButtonKind = "primary" | "danger" | "default" | "ghost";
const buttonClasses: Record<ButtonKind, string> = {
  primary: "bg-sky-600 text-white hover:bg-sky-500 border-sky-500",
  danger: "bg-red-700 text-white hover:bg-red-600 border-red-600",
  default: "bg-neutral-800 text-neutral-200 hover:bg-neutral-700 border-neutral-700",
  ghost: "bg-transparent text-neutral-300 hover:bg-neutral-800 border-transparent",
};

export function Button({ kind = "default", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind }) {
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40 ${buttonClasses[kind]} ${className}`}
    />
  );
}

export function Panel({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-md border border-neutral-800 bg-neutral-900/60 ${className}`}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 border-b border-neutral-800 px-3 py-2">
          <h2 className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">{title}</h2>
          <div className="flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className="p-3">{children}</div>
    </section>
  );
}

/** A copyable command, shown as plain text. */
export function CommandLine({ command }: { command: string }) {
  return (
    <div className="group flex items-center gap-2 rounded bg-black/40 px-2 py-1 font-mono text-xs text-neutral-200">
      <span className="text-neutral-500 select-none">$</span>
      <span className="flex-1 break-all">{command}</span>
      <button
        type="button"
        className="text-[11px] text-neutral-500 opacity-0 group-hover:opacity-100 hover:text-neutral-200"
        onClick={() => void navigator.clipboard?.writeText(command)}
      >
        copy
      </button>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-neutral-700 bg-neutral-800 px-1 font-mono text-[10px] text-neutral-400">{children}</kbd>;
}
