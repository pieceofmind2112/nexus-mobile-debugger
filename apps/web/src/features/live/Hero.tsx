/**
 * The Live debugger's hero card (dark in light and dark; a silver window under Windows 98). Shows only what the
 * agent knows; anything it does not know is an em dash.
 */
import { useEffect, useMemo, useState } from "react";
import { isIosDebugStatus, type CaptureStatusInfo, type ListedDevice, type PauseInterval, type SessionDetail } from "@nexus-mobile/event-engine/protocol";
import { useActions, useApp, useRuntime, useTheme } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { isActive } from "../../app/state.ts";
import { Icon } from "../../components/icons.tsx";
import { Badge, Button, StatusPill } from "../../components/ui.tsx";
import { useStore } from "../../lib/store.ts";
import { fixedSurfaceTheme } from "../../lib/theme.ts";
import { readiness } from "../devices/readiness.ts";
import { activityBuckets, captureDuration, formatDuration, heroIdentity, type ActivityBucket } from "./model.ts";
import { CapturePill } from "./status.tsx";
import { ATTENTION_TAB_ID, openNeedsAttention, WORKBENCH_PANEL_ID } from "./tabs.ts";
import { plural } from "../../lib/plural.ts";

const DASH = "—";

/** Re-renders once a second while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}

export function Hero({
  device,
  active,
  ended,
  session,
  events,
  needAttention,
  versionName,
  onStart,
  canStart,
}: {
  device: ListedDevice | null;
  active: CaptureStatusInfo | null;
  ended: CaptureStatusInfo | null;
  session: SessionDetail | null;
  /** Host receive times of the loaded events (ISO). */
  events: { received: readonly string[]; total: number };
  needAttention: number;
  versionName: string | null;
  onStart: () => void;
  canStart: boolean;
}) {
  const capturing = active !== null;
  const now = useNow(capturing);
  const pauses: PauseInterval[] | undefined = active?.pauses ?? session?.pauses;
  const duration = active
    ? captureDuration(active.startedAt, null, active.pauses, now)
    : session && session.ended_at
      ? captureDuration(session.started_at, session.ended_at, session.pauses, now)
      : null;
  const buckets = useMemo(() => (capturing ? activityBuckets(events.received, pauses, now) : null), [capturing, events.received, pauses, now]);
  const pkg = active?.packageName ?? session?.app_identifier ?? null;
  const state = active?.state ?? session?.status ?? ended?.state ?? null;
  // Milestone 15: the identity belongs to the shown session; the selected device is named below it when they differ.
  const { model, os, platform, selectedOther } = heroIdentity(device, active, session);
  const [{ theme }] = useTheme();

  return (
    <section
      data-theme={fixedSurfaceTheme(theme)}
      aria-label="Current capture"
      className="nx-hero relative isolate mb-5 grid min-h-[150px] grid-cols-[minmax(300px,1.17fr)_minmax(300px,1fr)_minmax(200px,.85fr)] items-center overflow-hidden rounded-[13px] border border-hero-line text-hero-ink shadow-card max-[1100px]:grid-cols-[minmax(270px,1.1fr)_minmax(240px,1fr)] max-[1100px]:[&>*:nth-child(3)]:col-span-2 max-[1100px]:[&>*:nth-child(3)]:border-t max-[1100px]:[&>*:nth-child(3)]:py-3"
    >
      <div className="flex min-w-0 items-center self-stretch">
        <PhoneArt idle={!capturing || active?.state === "paused"} />
        <div className="min-w-0 py-4 pr-4">
          <div className="flex flex-wrap items-center gap-2">
            {capturing || state ? <CapturePill state={state} /> : <StatusPill tone="slate">Not capturing</StatusPill>}
            {!selectedOther && <DebugModeChip device={device} active={active} />}
          </div>
          <h2 className="mt-2 mb-px truncate text-[22px] font-semibold tracking-[-0.85px]">
            {model ?? (device ? "Unknown model" : "No device connected")}
          </h2>
          <p className="text-[13px] text-hero-sub">
            {device || session ? (
              <>
                {platform === "ios" ? "iOS" : "Android"}
                <span className="px-1 text-hero-muted" aria-hidden>
                  ·
                </span>
                {os ?? DASH}
              </>
            ) : (
              "Connect a phone with USB, then choose it in Change device."
            )}
          </p>
          {selectedOther && (
            <p className="truncate text-[12px] text-hero-muted">
              Selected device:{" "}
              <a href={href.devices()} className="underline-offset-2 hover:text-hero-ink hover:underline" title="The device Start capture uses (Change device…)">
                {selectedOther}
              </a>
            </p>
          )}
          <p className="mt-0.5 truncate font-mono text-[12px] leading-[1.6] text-hero-muted" title={pkg ?? undefined}>
            {pkg ?? DASH}
            {pkg && (
              <>
                <span className="px-1" aria-hidden>
                  ·
                </span>
                <span title="versionName, as the app reported it">{versionName ? `v${versionName}` : DASH}</span>
              </>
            )}
          </p>
          <OtherCaptures />
        </div>
      </div>

      {capturing || session ? (
        <div className="flex items-center justify-between gap-4 self-stretch border-x border-hero-line px-[clamp(17px,2.4vw,44px)] py-3">
          <Metric label="Events" value={String(active ? active.counts.events : events.total)} title="Events stored in this session" />
          <Metric
            label="Need attention"
            value={String(needAttention)}
            title="Loaded events with at least one QA finding (a rule failure or a possible duplicate). Opens the Needs attention list."
            attention={needAttention > 0}
            controls={WORKBENCH_PANEL_ID}
            onClick={() => {
              openNeedsAttention(!window.matchMedia("(min-width: 1024px)").matches);
              requestAnimationFrame(() => document.getElementById(ATTENTION_TAB_ID)?.focus());
            }}
          />
          <Metric
            label="Duration"
            value={duration ? formatDuration(duration.activeMs) : DASH}
            title={duration ? `Paused time excluded: ${formatDuration(duration.pausedMs)} paused (${formatDuration(duration.totalMs)} wall time)` : "Duration is known once the session is loaded"}
          />
        </div>
      ) : (
        <NotCapturingMiddle device={device} />
      )}

      <div className="px-[clamp(18px,2.6vw,46px)]">
        {capturing && buckets ? (
          <ActivityChart buckets={buckets} />
        ) : (
          <div className="flex flex-col items-start gap-2 py-3">
            <Button kind="primary" size="md" icon="play" onClick={onStart} disabled={!canStart}>
              Start capture
            </Button>
            <a href={href.devices()} className="text-[12px] text-hero-sub underline-offset-2 hover:text-hero-ink hover:underline">
              Change device…
            </a>
          </div>
        )}
      </div>
    </section>
  );
}

function Metric(props: { label: string; value: string; title: string; attention?: boolean; onClick?: () => void; controls?: string }) {
  const { label, value, title, attention = false, onClick, controls } = props;
  const body = (
    <>
      <span className="block text-[12px] font-medium text-hero-sub">{label}</span>
      <strong className={`mt-1 block font-mono text-[clamp(22px,2vw,32px)] leading-[1.25] font-medium tracking-[-1.4px] tabular-nums ${attention ? "text-error" : ""}`}>{value}</strong>
    </>
  );
  // Milestone 14: Need attention opens the stream card's Needs attention tab; it looks the same apart from a hover state.
  if (onClick) {
    return (
      <button type="button" title={title} aria-controls={controls} onClick={onClick} className="-m-2 cursor-pointer rounded-lg p-2 text-left text-hero-ink hover:bg-white/[0.07]">
        {body}
      </button>
    );
  }
  return <div title={title}>{body}</div>;
}

/** Readiness at a glance when not capturing: what is done, and the first thing still in the way. */
function NotCapturingMiddle({ device }: { device: ListedDevice | null }) {
  const { store } = useRuntime();
  const state = useStore(store, (s) => s);
  const { steps } = useMemo(() => readiness(state), [state]);
  const done = steps.filter((s) => s.state === "done" || s.state === "info").length;
  const next = steps.find((s) => s.state === "blocked" || s.state === "warning" || s.state === "pending");
  return (
    <div className="self-stretch border-x border-hero-line px-[clamp(17px,2.4vw,44px)] py-4">
      <div className="text-[12px] font-medium text-hero-sub">Readiness</div>
      <p className="mt-1 font-mono text-[22px] font-medium tracking-[-1px] tabular-nums">
        {done}/{steps.length} <span className="text-[12px] tracking-normal text-hero-muted">steps ready</span>
      </p>
      {!device ? (
        <p className="mt-1 text-[12px] text-hero-sub">No device connected.</p>
      ) : next ? (
        <p className="mt-1 line-clamp-2 text-[12px] text-hero-sub" title={next.detail}>
          {next.state === "blocked" ? (
            <Badge tone="error">blocked</Badge>
          ) : next.state === "warning" ? (
            <Badge tone="warn">warning</Badge>
          ) : (
            <Badge tone="slate">next</Badge>
          )}{" "}
          {next.label}: {next.detail}
        </p>
      ) : (
        <p className="mt-1 text-[12px] text-hero-sub">Ready to capture.</p>
      )}
    </div>
  );
}

/** Per-second bars, last 60 s, by host receive time. Paused seconds are a band, not bars. */
export function ActivityChart({ buckets }: { buckets: readonly ActivityBucket[] }) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const total = buckets.reduce((n, b) => n + b.count, 0);
  const pausedSecs = buckets.filter((b) => b.paused).length;
  const W = buckets.length * 4;
  const H = 40;
  return (
    <figure className="m-0 py-3">
      <figcaption className="flex items-center justify-between text-[12px] font-medium text-hero-sub">
        <span className="flex items-center gap-1.5">
          <span className="text-hero-bar">
            <Icon name="activity" size={13} />
          </span>
          Event activity
        </span>
        <small className="rounded border border-hero-line px-1.5 py-0.5 font-mono text-[10px] text-hero-muted">last {buckets.length}s</small>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="mt-2 mb-1 block h-[42px] w-full border-b border-hero-line"
        role="img"
        aria-label={`${plural(total, "event")} received in the last ${buckets.length} seconds${pausedSecs ? `; paused for ${pausedSecs} of them` : ""}`}
      >
        {[10, 20, 30].map((y) => (
          <line key={y} x1="0" x2={W} y1={y} y2={y} stroke="#46566844" strokeWidth="0.5" vectorEffect="non-scaling-stroke" />
        ))}
        {buckets.map((b, i) =>
          b.paused ? <rect key={`p${i}`} x={i * 4} y="0" width="4" height={H} fill="var(--nx-hero-pause)" opacity="0.16" /> : null,
        )}
        {buckets.map((b, i) => {
          if (b.count === 0) return null;
          const h = Math.max(2, (b.count / max) * (H - 2));
          return <rect key={i} x={i * 4 + 0.5} y={H - h} width="3" height={h} rx="0.5" fill="var(--nx-hero-bar)" />;
        })}
      </svg>
      <div className="flex justify-between font-mono text-[10px] text-hero-muted">
        <span>−{buckets.length}s</span>
        {pausedSecs > 0 && (
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-[1px] bg-hero-pause/40" aria-hidden /> paused
          </span>
        )}
        <span>now</span>
      </div>
    </figure>
  );
}

function PhoneArt({ idle }: { idle: boolean }) {
  return (
    <div className="nx-device-art relative h-[150px] w-[clamp(140px,10vw,180px)] flex-none overflow-hidden" aria-hidden>
      <div className="nx-iso-grid" />
      <div className="nx-platform" style={{ marginTop: 28, opacity: 0.35 }} />
      <div className="nx-platform" style={{ marginTop: 21, opacity: 0.65 }} />
      <div className="nx-platform" style={{ marginTop: 14, opacity: 0.75, borderColor: "#48ceba" }} />
      <div className="nx-phone" data-idle={idle ? "" : undefined}>
        <div className="nx-phone-face">
          <span className="absolute top-[7px] left-1/2 h-1 w-[17px] -translate-x-1/2 rounded bg-[#071a24]" />
          <span className="absolute bottom-[5px] left-1/2 h-0.5 w-[18px] -translate-x-1/2 rounded bg-[#6ba9ab]" />
          <span className="absolute inset-0 grid place-items-center text-[#5bf8cc] drop-shadow-[0_0_4px_#3acba6]">
            <Icon name="pulse" size={39} strokeWidth={1.5} />
          </span>
        </div>
      </div>
    </div>
  );
}

/** The debug-mode state that used to sit in the header, for the selected device. */
function DebugModeChip({ device, active }: { device: ListedDevice | null; active: CaptureStatusInfo | null }) {
  const debugMode = useApp((s) => s.debugMode);
  if (!device) return null;
  const dm = debugMode?.deviceId === device.id ? debugMode.status : null;
  if (device.platform === "ios") {
    const o = active?.ios?.debug ?? (isIosDebugStatus(dm) ? dm.observed : null);
    if (o?.state === "on") return <Badge tone="warn" title={o.detail}>Debug mode ON (seen in the log)</Badge>;
    if (o?.state === "off") return <Badge tone="error" title={o.detail}>Debug mode off: no iOS events</Badge>;
    return <Badge tone="slate" title="iOS has no setting to read: debug mode shows in the log when the app starts">Debug mode not seen yet</Badge>;
  }
  if (dm && !isIosDebugStatus(dm)) {
    return dm.enabledFor ? (
      <Badge tone="warn" title={dm.description}>
        Debug mode ON for {dm.enabledFor}
      </Badge>
    ) : (
      <Badge tone="slate" title={dm.description}>
        Debug mode off
      </Badge>
    );
  }
  return <Badge tone="slate">Debug mode unknown</Badge>;
}

/** Captures running on other devices; choosing one switches the hero and the stream to it. */
function OtherCaptures() {
  const actions = useActions();
  const capture = useApp((s) => s.capture);
  const deviceId = useApp((s) => s.selectedDeviceId);
  const devices = useApp((s) => s.devices);
  const others = (capture?.captures ?? []).filter((c) => isActive(c) && c.deviceId !== deviceId);
  if (others.length === 0) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1 text-[12px] text-hero-sub">
      +{others.length} other capture{others.length === 1 ? "" : "s"}:
      {others.map((c) => {
        const d = devices?.devices.find((x) => x.id === c.deviceId);
        return (
          <button key={c.sessionId} type="button" className="rounded px-1 underline underline-offset-2 hover:text-hero-ink" onClick={() => actions.selectDevice(c.deviceId)}>
            {d?.model ?? c.deviceId}
          </button>
        );
      })}
    </p>
  );
}
