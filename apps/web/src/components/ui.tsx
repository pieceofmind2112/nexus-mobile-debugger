/**
 * Small presentational pieces (Milestone 7 design). Everything renders values
 * as text. Status tones (error, warn, ok, info, slate) only ever mean status;
 * the accent is for actions, selection and navigation.
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Icon, type IconName } from "./icons.tsx";

export type Tone = "neutral" | "ok" | "warn" | "error" | "info" | "slate" | "live";

const toneClasses: Record<Tone, string> = {
  neutral: "border-line bg-soft text-sub",
  ok: "border-ok-line bg-ok-soft text-ok",
  warn: "border-warn-line bg-warn-soft text-warn",
  error: "border-error-line bg-error-soft text-error",
  info: "border-info-line bg-info-soft text-info",
  slate: "border-slate-line bg-slate-soft text-slate",
  live: "border-ok-line bg-ok-soft text-ok",
};

export function Badge({ tone = "neutral", children, title, className = "" }: { tone?: Tone; children: ReactNode; title?: string; className?: string }) {
  return (
    <span title={title} className={`inline-flex items-center gap-1 rounded-[5px] border px-1.5 py-px text-[11px] leading-[1.45] font-medium whitespace-nowrap ${toneClasses[tone]} ${className}`}>
      {tone === "live" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-ok" aria-hidden />}
      {children}
    </span>
  );
}

/** Uppercase status pill (hero card, connection). The text always names the state. */
export function StatusPill({ tone, children, title, pulse = false }: { tone: Exclude<Tone, "live">; children: ReactNode; title?: string; pulse?: boolean }) {
  return (
    <span title={title} className={`inline-flex w-fit items-center gap-1.5 rounded-[5px] border px-[7px] py-[3px] text-[10px] leading-[1.2] font-bold tracking-[1.1px] whitespace-nowrap uppercase ${toneClasses[tone]}`}>
      <span className={`h-1.5 w-1.5 rounded-full bg-current ${pulse ? "animate-pulse" : ""}`} aria-hidden />
      {children}
    </span>
  );
}

/** The event source. Nexus Mobile reads GA4 (Firebase Analytics) only. */
export function SourceBadge() {
  return (
    <span className="inline-flex w-fit items-center gap-[5px] rounded-[5px] border border-line bg-surface px-1.5 py-[2px] text-[11px] leading-[1.45] font-medium whitespace-nowrap text-sub" title="Google Analytics 4 (Firebase Analytics SDK log)">
      <span className="h-1.5 w-1.5 rounded-full bg-cat-screen" aria-hidden />
      GA4
    </span>
  );
}

type ButtonKind = "primary" | "danger" | "default" | "ghost";
const buttonClasses: Record<ButtonKind, string> = {
  primary: "border-accent bg-accent text-on-accent hover:bg-accent-hover hover:border-accent-hover shadow-[0_1px_2px_#0c484c15]",
  danger: "border-error-line bg-error-soft text-error hover:border-error",
  default: "border-line-strong bg-control text-ink hover:bg-hover",
  ghost: "border-transparent bg-transparent text-sub hover:bg-hover hover:text-ink",
};

export function Button({
  kind = "default",
  size = "sm",
  icon,
  className = "",
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind; size?: "sm" | "md"; icon?: IconName }) {
  const sz = size === "md" ? "min-h-[38px] px-[13px] py-2 text-[14px] gap-2 rounded-[7px]" : "min-h-[28px] px-2.5 py-1 text-[12px] gap-1.5 rounded-md";
  return (
    <button
      type="button"
      {...rest}
      className={`inline-flex items-center justify-center border font-semibold whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-45 ${sz} ${buttonClasses[kind]} ${className}`}
    >
      {icon && <Icon name={icon} size={size === "md" ? 16 : 14} />}
      {children}
    </button>
  );
}

/** An icon-only button. `label` is its accessible name and tooltip. */
export function IconButton({ icon, label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex items-center justify-center rounded-[5px] p-1.5 text-sub hover:bg-hover hover:text-ink disabled:opacity-45 ${className}`}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

/** A card with the prototype's heading row (icon tile, title, optional count and actions). */
export function Card({
  title,
  icon,
  count,
  actions,
  children,
  className = "",
  bodyClassName = "p-4",
  headingId,
}: {
  title?: ReactNode;
  icon?: IconName;
  count?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  headingId?: string;
}) {
  return (
    <section aria-labelledby={headingId} className={`min-w-0 rounded-xl border border-line bg-surface shadow-card ${className}`}>
      {(title || actions) && (
        <header className="flex min-h-[52px] items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            {icon && (
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-[7px] bg-accent-soft text-accent-ink" aria-hidden>
                <Icon name={icon} size={16} />
              </span>
            )}
            <h2 id={headingId} className="truncate text-[16px] font-semibold tracking-[-0.4px] text-ink">
              {title}
            </h2>
            {count !== undefined && <span className="rounded-[5px] bg-soft px-1.5 py-1 font-mono text-[12px] leading-none font-semibold text-sub">{count}</span>}
          </div>
          <div className="flex flex-none items-center gap-2">{actions}</div>
        </header>
      )}
      <div className={bodyClassName}>{children}</div>
    </section>
  );
}

/** Kept for the pages that used the old panel; same look as Card. */
export function Panel({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card title={title} actions={actions} className={className} bodyClassName="p-3">
      {children}
    </Card>
  );
}

/** Small uppercase section label. */
export function SectionLabel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <h3 className={`text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase ${className}`}>{children}</h3>;
}

/** A styled banner. `role` follows urgency: alert for errors, status otherwise. */
export function Banner({ tone, icon, children, actions }: { tone: "error" | "warn" | "info" | "ok"; icon?: IconName; children: ReactNode; actions?: ReactNode }) {
  const cls = { error: "border-error-line bg-error-soft", warn: "border-warn-line bg-warn-soft", info: "border-info-line bg-info-soft", ok: "border-ok-line bg-ok-soft" }[tone];
  const ico = { error: "error", warn: "warning", info: "info", ok: "check" }[tone] as IconName;
  const fg = { error: "text-error", warn: "text-warn", info: "text-info", ok: "text-ok" }[tone];
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`flex items-start gap-3 rounded-lg border px-3.5 py-2.5 text-[13px] text-ink ${cls}`}>
      <span className={`mt-px ${fg}`}>
        <Icon name={icon ?? ico} size={16} />
      </span>
      <div className="min-w-0 flex-1">{children}</div>
      {actions && <div className="flex flex-none items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A two- or three-way segmented toggle (radio semantics). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string; icon?: IconName; title?: string }>;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-[7px] border border-line bg-soft p-[3px]">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[12px] font-medium ${value === o.value ? "bg-surface text-accent-ink shadow-[0_1px_3px_#1428371c]" : "text-sub hover:text-ink"}`}
        >
          {o.icon && <Icon name={o.icon} size={14} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A copyable command, shown as plain text. */
export function CommandLine({ command }: { command: string }) {
  return (
    <div className="group flex items-center gap-2 rounded-md border border-line bg-soft px-2 py-1 font-mono text-xs text-ink">
      <span className="text-muted select-none">$</span>
      <span className="flex-1 break-all">{command}</span>
      <button
        type="button"
        className="text-[11px] text-muted opacity-0 group-hover:opacity-100 hover:text-ink focus-visible:opacity-100"
        onClick={() => void navigator.clipboard?.writeText(command)}
      >
        copy
      </button>
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line bg-soft px-1 font-mono text-[10.5px] whitespace-nowrap text-muted">{children}</kbd>;
}

/** Shared input look. */
export const inputClass =
  "rounded-md border border-line-strong bg-control px-2.5 py-1.5 text-[13px] text-ink placeholder:text-muted disabled:opacity-60 aria-[invalid=true]:border-error";
