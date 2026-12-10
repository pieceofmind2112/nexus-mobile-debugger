/**
 * App shell (Milestone 7): masthead (wordmark, nav, theme toggle, agent
 * connection pill), app-wide banners and toasts, and the page.
 */
import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Icon, type IconName } from "../components/icons.tsx";
import { Badge, Banner, Button, StatusPill, type Tone } from "../components/ui.tsx";
import { EventPage } from "../features/inspector/EventPage.tsx";
import { LiveDebugger } from "../features/live/LiveDebugger.tsx";
import { RulesPage } from "../features/qa/RulesPage.tsx";
import { ComparePage } from "../features/saved/ComparePage.tsx";
import { SavedEventsPage } from "../features/saved/SavedEventsPage.tsx";
import { SavedRunsPage } from "../features/saved/SavedRunsPage.tsx";
import { ReportPage } from "../features/report/ReportPage.tsx";
import { PassReportPage, passPageKey } from "../features/report/PassReportPage.tsx";
import { SequencePage, SequencesPage } from "../features/sequences/SequencesPage.tsx";
import { SessionHistory } from "../features/sessions/SessionHistory.tsx";
import { SessionTimeline } from "../features/sessions/SessionTimeline.tsx";
import { SettingsPage } from "../features/settings/SettingsPage.tsx";
import { fixedSurfaceTheme, THEME_LABELS, THEMES, WIN98_SCHEME_LABELS, WIN98_SCHEMES, type Theme, type Win98Scheme } from "../lib/theme.ts";
import { useApp, useRuntime, useTheme } from "./context.tsx";
import { restartBannerText } from "./restart.ts";
import { deviceDrawerOpen, href, navSection, parseRoute, type Route } from "./route.ts";
import { dismissRestartNotice, type Connection } from "./state.ts";

type Section = ReturnType<typeof navSection>;

const NAV: Array<{ section: Section; label: string; icon: IconName; href: string }> = [
  { section: "live", label: "Live debugger", icon: "pulse", href: href.live() },
  { section: "sessions", label: "Sessions", icon: "layers", href: href.sessions() },
  { section: "saved", label: "Saved events", icon: "bookmark", href: href.saved() },
  { section: "runs", label: "Saved runs", icon: "flag", href: href.runs() },
  { section: "sequences", label: "Sequences", icon: "order", href: href.sequences() },
  { section: "rules", label: "Rules", icon: "rules", href: href.rules() },
  { section: "settings", label: "Settings", icon: "gear", href: href.settings() },
];

function useRoute(): Route {
  const hash = useSyncExternalStore(
    (cb) => {
      window.addEventListener("hashchange", cb);
      return () => window.removeEventListener("hashchange", cb);
    },
    () => window.location.hash,
  );
  return useMemo(() => parseRoute(hash), [hash]);
}

function Page({ route, recentPackages }: { route: Route; recentPackages: () => string[] }) {
  switch (route.page) {
    case "live":
    case "devices":
      return <LiveDebugger drawerOpen={deviceDrawerOpen(route)} recentPackages={recentPackages} />;
    case "sessions":
      return <SessionHistory />;
    case "session":
      return <SessionTimeline key={route.sessionId} sessionId={route.sessionId} eventId={route.eventId} />;
    case "event":
      return <EventPage key={route.eventId} eventId={route.eventId} />;
    case "rules":
      return <RulesPage app={route.app} recentPackages={recentPackages} />;
    case "settings":
      return <SettingsPage />;
    case "saved":
      return <SavedEventsPage eventId={route.eventId} />;
    case "runs":
      return <SavedRunsPage />;
    case "compare":
      return <ComparePage key={`${route.runId}|${route.baselineId}`} runId={route.runId} baselineId={route.baselineId} />;
    case "sequences":
      return <SequencesPage recentPackages={recentPackages} />;
    case "sequence-new":
      return <SequencePage key={`new|${route.app}`} sequenceId={null} app={route.app} sessionId={null} />;
    case "sequence":
      return <SequencePage key={route.sequenceId} sequenceId={route.sequenceId} app={null} sessionId={route.sessionId} />;
    case "report":
      return <ReportPage key={`${route.sessionId}|${route.sequenceId ?? ""}|${route.against ?? ""}`} sessionId={route.sessionId} sequenceId={route.sequenceId} against={route.against} />;
    case "pass-report":
      return <PassReportPage key={passPageKey(window.location.hash)} sessionIds={route.sessionIds} name={route.name} sequenceIds={route.sequenceIds} notice={route.notice} />;
  }
}

export function App({ recentPackages }: { recentPackages: () => string[] }) {
  const route = useRoute();
  return (
    <div className="flex h-full min-w-[900px] flex-col">
      <Masthead section={navSection(route)} />
      <main className="nx-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1760px] px-[clamp(20px,3.1vw,60px)] pt-6 pb-8">
          <AppBanners />
          <Page route={route} recentPackages={recentPackages} />
        </div>
      </main>
      <AgentErrorToasts />
    </div>
  );
}

/** Page title row: crumb "NEXUS MOBILE / <page>", H1, one line of description, and the page's actions. */
export function PageIntro({ page, title, description, actions }: { page: string; title?: ReactNode; description: ReactNode; actions?: ReactNode }) {
  return (
    <div className="nx-page-head mb-5 flex flex-wrap items-center justify-between gap-4">
      <div className="nx-page-text min-w-0">
        <p className="mb-1.5 flex items-center gap-2 text-[10px] font-bold tracking-[1.65px] text-muted uppercase">
          <span className="h-1.5 w-1.5 rounded-[1px] bg-accent" aria-hidden />
          Nexus Mobile <span className="font-normal text-muted" aria-hidden>/</span> <span className="sr-only">:</span>
          {page}
        </p>
        <h1 className="text-[clamp(28px,2.6vw,40px)] leading-[1.12] font-semibold tracking-[-1.6px] text-ink">{title ?? page}</h1>
        <p className="mt-1.5 text-[14px] text-sub">{description}</p>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
    </div>
  );
}

function Masthead({ section }: { section: Section }) {
  const saved = useApp((s) => s.saved);
  const counts: Partial<Record<Section, number>> = saved ? { saved: saved.eventIds.size, runs: saved.runs } : {};
  const [{ theme }] = useTheme();
  return (
    <header data-theme={fixedSurfaceTheme(theme)} className="nx-mast shrink-0 bg-mast text-mast-strong">
      <div className="mx-auto flex h-14 max-w-[1760px] items-center gap-[clamp(20px,3.5vw,64px)] px-[clamp(20px,3.1vw,60px)]">
        <a href={href.live()} className="flex flex-none items-center gap-3 rounded" aria-label="Nexus Mobile: Live debugger">
          <Brandmark />
          {/* On a narrow window the seven nav items need the room: the mark stays, the link keeps its name. */}
          <span className={`text-[22px] leading-none font-bold tracking-[-1.2px] ${theme === "win98" ? "max-[1599px]:hidden" : "max-[1439px]:hidden"}`}>Nexus Mobile</span>
        </a>
        <nav aria-label="Main" className="flex h-full items-stretch gap-[clamp(14px,1.8vw,26px)]">
          {NAV.map((n) => {
            const current = section === n.section;
            return (
              <a
                key={n.section}
                href={n.href}
                aria-current={current ? "page" : undefined}
                className={`relative flex items-center gap-2 px-0.5 text-[14px] font-medium whitespace-nowrap ${current ? "text-mast-strong" : "text-mast-ink hover:text-mast-strong"}`}
              >
                <span className={current ? "text-mast-accent" : ""}>
                  <Icon name={n.icon} size={17} />
                </span>
                {n.label}
                {counts[n.section] !== undefined && counts[n.section]! > 0 && (
                  <span className="rounded-[4px] bg-mast-chip px-1 py-px font-mono text-[11px] leading-none text-mast-chip-ink" aria-label={`(${counts[n.section]})`}>
                    {counts[n.section]}
                  </span>
                )}
                {current && <span className="absolute inset-x-0 bottom-0 h-[3px] bg-mast-accent" aria-hidden />}
              </a>
            );
          })}
        </nav>
        <div className="ml-auto flex flex-none items-center gap-3">
          <ThemePicker />
          <ConnectionPill compact={theme === "win98" ? "max-[1599px]:sr-only" : "max-[1439px]:sr-only"} />
        </div>
      </div>
    </header>
  );
}

/** Two offset chevrons drawn with SVG (after the prototype's mark; no raster). */
function Brandmark() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true" focusable="false" className="flex-none">
      <path d="M2 3.5 8.5 10 2 16.5" fill="none" stroke="#25e2b9" strokeWidth="3.2" strokeLinecap="square" />
      <path d="M10 6.5 16.5 13 10 19.5" fill="none" stroke="#0dc3c7" strokeWidth="3.2" strokeLinecap="square" />
    </svg>
  );
}

/** Light / Dark / Windows 98, and the Windows 98 Appearance scheme while that theme is on. */
function ThemePicker() {
  const [{ theme, win98Scheme }, setTheme] = useTheme();
  const select = "h-[30px] rounded-md border border-mast-line bg-mast-chip px-2 text-[12px] text-mast-chip-ink";
  return (
    <div className="flex items-center gap-2">
      <select aria-label="Theme" title="Theme" value={theme} onChange={(e) => setTheme({ theme: e.target.value as Theme })} className={select}>
        {THEMES.map((t) => (
          <option key={t} value={t}>
            {THEME_LABELS[t]}
          </option>
        ))}
      </select>
      {theme === "win98" && (
        <select
          aria-label="Windows 98 color scheme"
          title="Appearance scheme"
          value={win98Scheme}
          onChange={(e) => setTheme({ win98Scheme: e.target.value as Win98Scheme })}
          className={select}
        >
          {WIN98_SCHEMES.map((s) => (
            <option key={s} value={s}>
              {WIN98_SCHEME_LABELS[s]}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

export function connectionLabel(c: Connection): { tone: Exclude<Tone, "live" | "neutral">; text: string; detail: string } {
  switch (c.kind) {
    case "live":
      return { tone: "ok", text: "Agent connected", detail: "Connected to the local agent; events arrive live." };
    case "syncing":
      return { tone: "info", text: "Syncing", detail: "Connected; re-reading the agent's state." };
    case "connecting":
      return { tone: "info", text: c.attempt ? `Reconnecting (${c.attempt})` : "Connecting", detail: "Connecting to the local agent." };
    case "waiting":
      return c.agentReachable
        ? { tone: "slate", text: "Reconnecting", detail: c.reason }
        : { tone: "slate", text: "Agent offline", detail: c.reason };
    case "auth_failed":
      return { tone: "error", text: "Token refused", detail: c.message };
    case "protocol_mismatch":
      return { tone: "error", text: "Version mismatch", detail: c.message };
  }
}

/** `compact`: the class that hides the words on a narrow window (Windows 98 needs more room for its scheme picker). */
function ConnectionPill({ compact }: { compact: string }) {
  const c = useApp((s) => s.connection);
  const { tone, text, detail } = connectionLabel(c);
  return (
    <span role="status" aria-label={`Agent connection: ${text}`}>
      <StatusPill tone={tone} title={`${text}. ${detail}`} pulse={c.kind === "live"}>
        {/* On a narrow window only the dot shows; the status keeps its words for screen readers and the tooltip. */}
        <span className={compact}>{text}</span>
      </StatusPill>
    </span>
  );
}

function AppBanners() {
  return (
    <div className="flex flex-col gap-2 empty:hidden [&:not(:empty)]:mb-4">
      <ConnectionBanner />
      <RestartBanner />
    </div>
  );
}

/** The agent restarted (new token) or closed sessions a crashed agent left active. Dismissible. */
function RestartBanner() {
  const notice = useApp((s) => s.agentRestart);
  const { store } = useRuntime();
  if (!notice) return null;
  const t = restartBannerText(notice);
  return (
    <Banner tone="info" icon="refresh" actions={<Button onClick={() => store.set(dismissRestartNotice)}>Dismiss</Button>}>
      <p className="font-medium">{t.headline}</p>
      {t.details.map((d) => (
        <p key={d} className="mt-0.5 text-[12px] text-sub">
          {d}
        </p>
      ))}
      {notice.recoveredSessions.length > 0 && (
        <ul className="mt-1 flex flex-wrap gap-x-3 text-[12px]">
          {notice.recoveredSessions.map((r) => (
            <li key={r.sessionId}>
              <a className="font-mono text-accent-ink underline" href={href.session(r.sessionId)}>
                {r.sessionId}
              </a>{" "}
              <span className="text-sub">
                ({r.platform}, {r.deviceId}, was {r.previousStatus})
              </span>
            </li>
          ))}
        </ul>
      )}
    </Banner>
  );
}

function ConnectionBanner() {
  const c = useApp((s) => s.connection);
  const { client } = useRuntime();
  if (c.kind === "auth_failed" || c.kind === "protocol_mismatch") {
    return (
      <Banner tone="error" actions={<Button onClick={() => window.location.reload()}>Reload</Button>}>
        {c.message}
      </Banner>
    );
  }
  if (c.kind === "waiting") {
    return (
      <Banner tone="warn" icon="plug" actions={<Button onClick={() => client.reconnectNow()}>Retry now</Button>}>
        {c.reason} Retrying automatically.{" "}
        {c.agentReachable
          ? "The agent keeps capturing and storing events; this page catches up when it reconnects."
          : "Nothing is captured while the agent is not running."}
      </Banner>
    );
  }
  return null;
}

/** agent.error messages as toasts, newest first. Dismissing hides a toast here; the drawer's capture details keep the list. */
function AgentErrorToasts() {
  const errors = useApp((s) => s.agentErrors);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const key = (e: (typeof errors)[number]) => `${e.at}|${e.code}|${e.message}`;
  const shown = errors.map((e) => ({ e, k: key(e) })).filter((x) => !dismissed.has(x.k)).slice(0, 4);
  if (shown.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-40 flex w-[380px] max-w-[calc(100vw-40px)] flex-col gap-2" aria-live="polite">
      {shown.map(({ e, k }) => (
        <div key={k} role="alert" className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-error-line bg-surface px-3.5 py-2.5 text-[13px] shadow-pop">
          <span className="mt-px text-error">
            <Icon name="error" size={16} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
              Agent error <Badge tone="error">{e.code}</Badge>
            </p>
            <p className="mt-0.5 break-words text-sub">{e.message}</p>
          </div>
          <button
            type="button"
            aria-label="Dismiss this agent error"
            className="rounded p-0.5 text-muted hover:text-ink"
            onClick={() => setDismissed((s) => new Set([...s, k]))}
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
