/**
 * iOS attribution: by pid, never by process name (spike doc §3.3 Q1: the
 * TestFlight and App Store CFA Play both run as `CFAPlay`).
 *
 *   pid -> executable        devicectl device info processes
 *   executable -> app        the app whose bundle folder contains it (devicectl device info apps)
 *   app -> bundle id
 *
 * A pid launched by the agent (devicectl process launch) is known at once.
 * Without devicectl nothing can be resolved: every pid becomes `ambiguous`.
 */
import { appForExecutable, parseDevicectlApps, parseDevicectlProcesses, type InstalledApp } from "./devices.ts";
import { iosCmd, type IosToolbox } from "./tools.ts";

export interface PidInfo {
  pid: number;
  processName: string;
  sdkVersion: string;
  firstSeenAt: string;
  status: "pending" | "resolved" | "ambiguous";
  source: "launch_pid" | "pid_process_list" | null;
  /** Null when resolved to a process that is not an installed app, or not resolved. */
  bundleId: string | null;
  executable: string | null;
  /** Why it is ambiguous. */
  reason: string | null;
  attempts: number;
}

export interface ResolverTiming {
  /** Delay before a retry after devicectl failed. */
  retryMs: number;
  /** devicectl attempts per pid before it is declared ambiguous. */
  maxAttempts: number;
}

export const DEFAULT_RESOLVER_TIMING: ResolverTiming = { retryMs: 1_000, maxAttempts: 3 };

export class PidResolver {
  private readonly pids = new Map<number, PidInfo>();
  private readonly tb: IosToolbox;
  private readonly devicectlId: string | null;
  private apps: InstalledApp[] | null;
  private readonly unavailableReason: string;
  private readonly onResolved: (pids: number[]) => void;
  private readonly timing: ResolverTiming;
  private running = false;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(o: {
    tb: IosToolbox;
    /** null: devicectl is not usable, so nothing can be resolved. */
    devicectlId: string | null;
    apps: InstalledApp[] | null;
    unavailableReason?: string;
    onResolved: (pids: number[]) => void;
    timing?: Partial<ResolverTiming>;
  }) {
    this.tb = o.tb;
    this.devicectlId = o.devicectlId;
    this.apps = o.apps;
    this.unavailableReason = o.unavailableReason ?? "devicectl is not available";
    this.onResolved = o.onResolved;
    this.timing = { ...DEFAULT_RESOLVER_TIMING, ...o.timing };
  }

  get canResolve() {
    return this.devicectlId !== null && this.apps !== null;
  }

  get(pid: number): PidInfo | undefined {
    return this.pids.get(pid);
  }

  all(): PidInfo[] {
    return [...this.pids.values()];
  }

  /** A record from `pid` arrived. Registers it and starts resolving it if it is new. */
  note(pid: number, processName: string, sdkVersion: string, at: string) {
    const known = this.pids.get(pid);
    if (known) {
      // A launched pid is registered before its first log line: fill in what the header says.
      if (!known.processName) Object.assign(known, { processName, sdkVersion });
      return;
    }
    this.pids.set(pid, { pid, processName, sdkVersion, firstSeenAt: at, status: "pending", source: null, bundleId: null, executable: null, reason: null, attempts: 0 });
    if (!this.canResolve) {
      this.settle(pid, { status: "ambiguous", reason: this.unavailableReason });
      return;
    }
    this.schedule(0);
  }

  /** The agent launched this pid with devicectl: authoritative. */
  markLaunched(pid: number, bundleId: string, executable: string | null, at: string) {
    const was = this.pids.get(pid);
    this.pids.set(pid, {
      pid, processName: was?.processName ?? "", sdkVersion: was?.sdkVersion ?? "", firstSeenAt: was?.firstSeenAt ?? at,
      status: "resolved", source: "launch_pid", bundleId, executable, reason: null, attempts: was?.attempts ?? 0,
    });
    if (was?.status === "pending") this.onResolved([pid]);
  }

  /** The SDK (re)started in a pid already known: look it up again (pid reuse). */
  invalidate(pid: number) {
    const p = this.pids.get(pid);
    if (!p || p.source === "launch_pid" || p.status === "pending" || !this.canResolve) return;
    p.status = "pending";
    p.attempts = 0;
    this.schedule(0);
  }

  /** Give up on a pending pid (too many records held for it, or capture stopping). */
  forceAmbiguous(pid: number, reason: string) {
    const p = this.pids.get(pid);
    if (!p || p.status !== "pending") return;
    this.settle(pid, { status: "ambiguous", reason });
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private settle(pid: number, v: Partial<PidInfo>) {
    const p = this.pids.get(pid);
    if (!p) return;
    Object.assign(p, v);
    this.onResolved([pid]);
  }

  private schedule(delay: number) {
    if (this.closed) return;
    if (this.running) {
      this.again = true;
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.resolvePending();
    }, delay);
  }

  private async resolvePending() {
    if (this.closed) return;
    const pending = [...this.pids.values()].filter((p) => p.status === "pending");
    if (pending.length === 0) return;
    this.running = true;
    const done: number[] = [];
    let retry = false;
    try {
      const r = await this.tb.devicectl(iosCmd.processes(this.devicectlId!), { timeoutMs: 20_000 });
      const procs = parseDevicectlProcesses(r.json);
      if (this.closed) return;
      // A failed read, not an empty list (an iPhone always runs some processes).
      if (r.outcome !== "success" || procs.size === 0) {
        for (const p of pending) {
          p.attempts++;
          if (p.attempts >= this.timing.maxAttempts) {
            Object.assign(p, { status: "ambiguous", reason: `devicectl could not list processes (${r.error ?? (r.stderr.trim().slice(0, 200) || `exit ${r.code}`)})` });
            done.push(p.pid);
          } else retry = true;
        }
      } else {
        let refreshed = false;
        for (const p of pending) {
          if (p.status !== "pending") continue;
          const exe = procs.get(p.pid);
          if (!exe) {
            Object.assign(p, { status: "ambiguous", reason: `pid ${p.pid} was not running when devicectl listed processes (it exited first)` });
            done.push(p.pid);
            continue;
          }
          let app = appForExecutable(exe, this.apps ?? []);
          if (!app && !refreshed) {
            // An app installed after capture started: read the list once more.
            refreshed = true;
            const a = await this.tb.devicectl(iosCmd.apps(this.devicectlId!), { timeoutMs: 20_000 });
            const apps = parseDevicectlApps(a.json);
            if (apps.length > 0) this.apps = apps;
            app = appForExecutable(exe, this.apps ?? []);
          }
          Object.assign(p, { status: "resolved", source: "pid_process_list", bundleId: app?.bundleId ?? null, executable: exe });
          done.push(p.pid);
        }
      }
    } catch (e) {
      for (const p of pending) {
        p.attempts++;
        if (p.attempts >= this.timing.maxAttempts) {
          Object.assign(p, { status: "ambiguous", reason: `resolving failed: ${e instanceof Error ? e.message : String(e)}` });
          done.push(p.pid);
        } else retry = true;
      }
    } finally {
      this.running = false;
    }
    if (done.length > 0 && !this.closed) this.onResolved(done);
    if (this.again || retry) {
      this.again = false;
      this.schedule(retry ? this.timing.retryMs : 0);
    }
  }
}
