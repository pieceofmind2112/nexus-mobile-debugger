/**
 * Device Manager readiness (spec §6A): six separate states, never one "Ready",
 * plus actionable problems. Pure: computed from AppState.
 */
import { packageNameError } from "../../app/actions.ts";
import { activeCaptureFor, endedCaptureFor, type AppState } from "../../app/state.ts";

/**
 * done: satisfied. info: satisfied by an explicit choice (e.g. debug mode left off on purpose).
 * pending: not yet / in progress. warning: works, with a caveat. blocked: needs the user.
 */
export type StepState = "done" | "info" | "pending" | "warning" | "blocked";

export interface ReadinessStep {
  id: "detected" | "authorized" | "app" | "debug_mode" | "stream" | "parsed";
  label: string;
  state: StepState;
  detail: string;
}

export interface Problem {
  id: string;
  severity: "error" | "warning" | "info";
  title: string;
  body: string;
  /** Exact commands the user can run (shown as text, copyable). */
  commands?: string[];
  /** Raw tool output, shown as text. */
  output?: string;
}

export interface Readiness {
  steps: ReadinessStep[];
  problems: Problem[];
}

export function readiness(s: AppState): Readiness {
  const listing = s.devices;
  const device = listing?.devices.find((d) => d.id === s.selectedDeviceId) ?? null;
  const active = activeCaptureFor(s.capture, s.selectedDeviceId);
  const ended = endedCaptureFor(s.capture, s.selectedDeviceId);
  const pkg = active?.packageName ?? s.packageName.trim();
  const pkgError = active ? null : packageNameError(pkg);
  const steps: ReadinessStep[] = [];
  const problems: Problem[] = [];

  // --- agent connection ----------------------------------------------------------
  const c = s.connection;
  if (c.kind === "auth_failed") problems.push({ id: "auth", severity: "error", title: "Agent token refused", body: c.message });
  else if (c.kind === "protocol_mismatch") problems.push({ id: "protocol", severity: "error", title: "UI and agent versions differ", body: c.message });
  else if (c.kind === "waiting" && !c.agentReachable) {
    problems.push({
      id: "agent_down", severity: "error", title: "Agent not reachable",
      body: `${c.reason} Start it (or restart \`pnpm dev\`); this page reconnects on its own. If the agent was restarted, reload the page: it gets a new token each launch.`,
      commands: ["pnpm dev", "pnpm agent"],
    });
  }

  // --- 1. detected -------------------------------------------------------------------
  if (!listing) {
    steps.push({ id: "detected", label: "Device detected", state: "pending", detail: "Waiting for the agent…" });
  } else if (listing.status === "adb_missing") {
    steps.push({ id: "detected", label: "Device detected", state: "blocked", detail: "adb is not installed" });
    problems.push({
      id: "adb_missing", severity: "error", title: "adb not found",
      body: `${listing.message ?? "adb was not found."} The agent looks for it again on every check, so no restart is needed after installing.`,
      commands: ["brew install --cask android-platform-tools", "GA4MD_ADB=/path/to/adb pnpm dev"],
    });
  } else if (listing.status === "adb_error") {
    steps.push({ id: "detected", label: "Device detected", state: "blocked", detail: "adb failed" });
    problems.push({ id: "adb_error", severity: "error", title: "adb failed", body: listing.message ?? "adb devices failed.", commands: ["adb kill-server", "adb devices -l"] });
  } else if (!device) {
    steps.push({ id: "detected", label: "Device detected", state: "blocked", detail: listing.devices.length ? "Select a device" : "No device connected" });
    if (listing.devices.length === 0) {
      problems.push({
        id: "no_device", severity: "warning", title: "No Android device connected",
        body: "Connect the phone with a USB data cable and turn on USB debugging (Settings › Developer options). If it is plugged in, check the cable and the USB mode.",
        commands: ["adb devices -l"],
      });
    }
  } else {
    steps.push({
      id: "detected", label: "Device detected", state: "done",
      detail: [device.model, device.osVersion, device.id].filter(Boolean).join(" · "),
    });
  }

  // --- 2. authorized -----------------------------------------------------------
  if (!device) {
    steps.push({ id: "authorized", label: "Device authorized", state: "pending", detail: "—" });
  } else if (device.state === "connected") {
    steps.push({ id: "authorized", label: "Device authorized", state: "done", detail: "USB debugging allowed for this computer" });
  } else if (device.state === "unauthorized") {
    steps.push({ id: "authorized", label: "Device authorized", state: "blocked", detail: "Waiting for “Allow USB debugging?”" });
    problems.push({
      id: "unauthorized", severity: "error", title: "Device unauthorized",
      body: "Unlock the phone and accept “Allow USB debugging?” (tick “Always allow from this computer”). If no prompt appears, unplug and replug the cable, or restart adb.",
      commands: ["adb kill-server", "adb devices -l"],
    });
  } else {
    steps.push({ id: "authorized", label: "Device authorized", state: "blocked", detail: `adb reports “${device.rawState}”` });
    problems.push({
      id: "device_offline", severity: "error", title: `Device ${device.state === "offline" ? "offline" : "not usable"}`,
      body: `adb reports the device as “${device.rawState}”. Unplug and replug the cable; if it persists, restart adb.`,
      commands: ["adb kill-server", "adb devices -l"],
    });
  }

  // --- 3. target app -----------------------------------------------------------------
  if (pkgError) steps.push({ id: "app", label: "Target app selected", state: pkg ? "blocked" : "pending", detail: pkgError });
  else steps.push({ id: "app", label: "Target app selected", state: "done", detail: active ? `${pkg} (installed: verified at capture start)` : `${pkg} (installation is checked when capture starts)` });

  // --- 4. debug mode ------------------------------------------------------------------
  const dm = s.debugMode?.deviceId === s.selectedDeviceId ? s.debugMode : null;
  if (!device || device.state !== "connected") {
    steps.push({ id: "debug_mode", label: "Firebase debug mode", state: "pending", detail: "Unknown until the device is authorized" });
  } else if (!dm || (!dm.status && !dm.error)) {
    steps.push({ id: "debug_mode", label: "Firebase debug mode", state: "pending", detail: "Checking…" });
  } else if (dm.error) {
    steps.push({ id: "debug_mode", label: "Firebase debug mode", state: "warning", detail: `Could not read it: ${dm.error}` });
  } else if (dm.status?.enabledFor === null) {
    steps.push({ id: "debug_mode", label: "Firebase debug mode", state: "info", detail: "Off. Not needed: verbose logging shows every event as it is logged." });
  } else if (dm.status?.enabledFor === pkg) {
    steps.push({ id: "debug_mode", label: "Firebase debug mode", state: "warning", detail: `On for ${pkg}: its events go to the production GA4 property as debug_mode events.` });
  } else {
    steps.push({ id: "debug_mode", label: "Firebase debug mode", state: "warning", detail: `On for another app (${dm.status?.enabledFor}), not ${pkg || "the target app"}.` });
  }

  // --- 5. log stream -----------------------------------------------------------------
  if (active) {
    const map: Record<string, [StepState, string]> = {
      starting: ["pending", "Starting: setting log tags, launching logcat…"],
      running: ["done", `logcat running${active.collectorPid ? ` (pid ${active.collectorPid})` : ""}`],
      restarting: ["warning", `logcat exited; restarting (restart ${active.restarts})`],
      device_disconnected: ["blocked", "Device disconnected: waiting for it to come back"],
      stopping: ["pending", "Stopping: restoring log tags…"],
    };
    const [state, detail] = map[active.state] ?? ["pending", active.state];
    steps.push({ id: "stream", label: "Log stream active", state, detail });
    if (active.state === "device_disconnected") {
      problems.push({
        id: "disconnected", severity: "warning", title: "Device disconnected during capture",
        body: "Reconnect the cable (and unlock the phone if adb asks again). The agent re-applies the log tags and resumes logcat where it stopped, without storing anything twice.",
      });
    }
    if (active.state === "restarting" && active.lastError) {
      problems.push({ id: "restarting", severity: "warning", title: "logcat exited unexpectedly", body: active.lastError, output: active.stderrTail || undefined });
    }
  } else if (ended?.state === "failed") {
    steps.push({ id: "stream", label: "Log stream active", state: "blocked", detail: "The last capture failed" });
    problems.push({
      id: "collector_failed", severity: "error", title: "Capture failed",
      body: `${ended.lastError ?? "The collector stopped."} The agent restores the log tags even after a failure; a pending restore is listed here if it could not. Start the capture again once the cause is fixed.`,
      output: ended.stderrTail || undefined,
    });
  } else {
    steps.push({ id: "stream", label: "Log stream active", state: "pending", detail: "Not capturing" });
  }

  // --- 6. events parsed -----------------------------------------------------------
  const counts = active?.counts;
  if (!counts) {
    steps.push({ id: "parsed", label: "Events parsed", state: "pending", detail: ended ? `Last capture: ${ended.counts.events} events` : "No capture running" });
  } else if (counts.events > 0) {
    steps.push({
      id: "parsed", label: "Events parsed", state: "done",
      detail: `${counts.events} event${counts.events === 1 ? "" : "s"}${counts.lastEventName ? ` · last: ${counts.lastEventName}` : ""}`,
    });
  } else if (counts.rawLines > 0) {
    steps.push({
      id: "parsed", label: "Events parsed", state: "pending",
      detail: `${counts.rawLines} log lines received, no ${pkg} events yet${counts.otherAppEvents ? ` (${counts.otherAppEvents} from other apps)` : ""}. Use the app on the phone.`,
    });
  } else {
    steps.push({ id: "parsed", label: "Events parsed", state: "pending", detail: "No Firebase log lines yet" });
  }

  // --- pending tag restores (any device) -----------------------------------------------
  for (const p of s.capture?.pendingCleanups ?? []) {
    problems.push({
      id: `cleanup_${p.sessionId}`, severity: "warning", title: `Log tag restore pending on ${p.deviceId}`,
      body: `${p.reason}. Or run these yourself:`,
      commands: p.manualCommands,
    });
  }

  return { steps, problems };
}
