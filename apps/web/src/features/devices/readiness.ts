/**
 * Device Manager readiness (spec §6A): six separate states, never one "Ready",
 * plus actionable problems. Pure: computed from AppState.
 */
import { isIosDebugStatus, type DeviceListing, type ListedDevice } from "@nexus-mobile/event-engine/protocol";
import { packageNameError } from "../../app/actions.ts";
import { activeCaptureFor, endedCaptureFor, type AppState } from "../../app/state.ts";
import { plural } from "../../lib/plural.ts";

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

  if (device?.platform === "ios") {
    iosReadiness(s, device, listing!, steps, problems);
    return { steps, problems };
  }

  // --- 1. detected -------------------------------------------------------------------
  if (!listing) {
    steps.push({ id: "detected", label: "Device detected", state: "pending", detail: "Waiting for the agent…" });
  } else if (listing.status === "adb_missing") {
    steps.push({ id: "detected", label: "Device detected", state: "blocked", detail: "adb is not installed" });
    problems.push({
      id: "adb_missing", severity: "error", title: "adb not found",
      body: `${listing.message ?? "adb was not found."} The agent looks for it again on every check, so no restart is needed after installing.`,
      commands: ["brew install --cask android-platform-tools", "NEXUS_MOBILE_ADB=/path/to/adb pnpm dev"],
    });
  } else if (listing.status === "adb_error") {
    steps.push({ id: "detected", label: "Device detected", state: "blocked", detail: "adb failed" });
    problems.push({ id: "adb_error", severity: "error", title: "adb failed", body: listing.message ?? "adb devices failed.", commands: ["adb kill-server", "adb devices -l"] });
  } else if (!device) {
    steps.push({ id: "detected", label: "Device detected", state: "blocked", detail: listing.devices.length ? "Select a device" : "No device connected" });
    if (listing.devices.length === 0) {
      problems.push({
        id: "no_device", severity: "warning", title: "No device connected",
        body:
          "Android: connect the phone with a USB data cable and turn on USB debugging (Settings › Developer options). " +
          "iPhone: connect it with a cable, unlock it, and tap Trust if it asks. If it is plugged in, check the cable and the USB mode.",
        commands: ["adb devices -l", ...(listing.ios && listing.ios.status !== "tools_missing" ? ["idevice_id -l"] : [])],
      });
    }
    iosToolProblems(listing, problems);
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
  const dmRaw = s.debugMode?.deviceId === s.selectedDeviceId ? s.debugMode : null;
  const dm = dmRaw && !isIosDebugStatus(dmRaw.status) ? { error: dmRaw.error, status: dmRaw.status } : null;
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
    steps.push({ id: "parsed", label: "Events parsed", state: "pending", detail: ended ? `Last capture: ${plural(ended.counts.events, "event")}` : "No capture running" });
  } else if (counts.events > 0) {
    steps.push({
      id: "parsed", label: "Events parsed", state: "done",
      detail: `${counts.events} event${counts.events === 1 ? "" : "s"}${counts.lastEventName ? ` · last: ${counts.lastEventName}` : ""}`,
    });
  } else if (counts.rawLines > 0) {
    steps.push({
      id: "parsed", label: "Events parsed", state: "pending",
      detail: `${plural(counts.rawLines, "log line")} received, no ${pkg} events yet${counts.otherAppEvents ? ` (${counts.otherAppEvents} from other apps)` : ""}. Use the app on the phone.`,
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

// ---------------------------------------------------------------------------
// iOS: the same six states, from libimobiledevice, devicectl and the log itself.
// ---------------------------------------------------------------------------

const IOS_TOOLS_COMMANDS = ["brew install libimobiledevice", "NEXUS_MOBILE_IDEVICE_DIR=/path/to/bin pnpm dev"];
const XCODE_DIR = "/Applications/Xcode.app/Contents/Developer";

function iosToolProblems(listing: DeviceListing, problems: Problem[]) {
  const ios = listing.ios;
  if (!ios) return;
  if (ios.status === "tools_missing") {
    problems.push({
      id: "ios_tools_missing", severity: "warning", title: "iPhone support: libimobiledevice not found",
      body: `${ios.message ?? "idevicesyslog / idevice_id / idevicepair were not found."} Needed only for iPhones; the agent looks again on every check.`,
      commands: IOS_TOOLS_COMMANDS,
    });
  } else if (ios.status === "error") {
    problems.push({ id: "ios_error", severity: "warning", title: "Listing iPhones failed", body: ios.message ?? "idevice_id failed.", commands: ["idevice_id -l"] });
  }
}

function devicectlProblem(listing: DeviceListing, problems: Problem[], needed: boolean) {
  const d = listing.ios?.devicectl;
  if (!d || d.available) return;
  problems.push({
    id: "devicectl_unavailable", severity: needed ? "error" : "warning", title: "devicectl not available",
    body:
      `${d.explanation} ` +
      (d.xcodeSelectPath?.includes("CommandLineTools")
        ? "xcode-select points at the Command Line Tools, which have no devicectl. The agent never changes xcode-select; point it at Xcode for its own commands instead."
        : ""),
    commands: [`NEXUS_MOBILE_DEVELOPER_DIR=${XCODE_DIR} pnpm dev`, `DEVELOPER_DIR=${XCODE_DIR} xcrun devicectl list devices`],
  });
}

function iosReadiness(s: AppState, device: ListedDevice, listing: DeviceListing, steps: ReadinessStep[], problems: Problem[]) {
  const active = activeCaptureFor(s.capture, device.id);
  const ended = endedCaptureFor(s.capture, device.id);
  const pkg = active?.packageName ?? s.packageName.trim();
  const pkgError = active ? null : packageNameError(pkg, "ios");
  const info = device.ios;
  const devicectlOk = !!listing.ios?.devicectl.available && !!info?.devicectlId;
  const launchDebug = (active?.ios?.mode ?? s.iosMode) === "launch_debug";

  // --- 1. detected
  steps.push({ id: "detected", label: "iPhone detected", state: "done", detail: [device.model, device.osVersion, device.id].filter(Boolean).join(" · ") });
  iosToolProblems(listing, problems);

  // --- 2. trusted (+ Developer Mode, which only the relaunch needs)
  if (device.state === "connected") {
    const dm = info?.developerMode ?? "unknown";
    steps.push({
      id: "authorized", label: "iPhone trusted", state: "done",
      detail: `Paired and trusted by this Mac · Developer Mode ${dm === "unknown" ? "unknown (needs devicectl)" : dm}`,
    });
    if (dm === "disabled") {
      problems.push({
        id: "developer_mode_disabled", severity: launchDebug ? "error" : "info", title: "Developer Mode is off on the iPhone",
        body:
          "Stream-only capture works without it. Relaunching the app with debug mode (or once with debug off) needs it: " +
          "Settings › Privacy & Security › Developer Mode, then restart the iPhone and confirm.",
      });
    }
  } else {
    steps.push({ id: "authorized", label: "iPhone trusted", state: "blocked", detail: info?.trustDetail ?? device.rawState });
    problems.push({
      id: "ios_not_trusted", severity: "error", title: "iPhone not trusted by this Mac",
      body: "Unlock the iPhone and tap Trust on “Trust This Computer?”, then enter the passcode. If no prompt appears, unplug and replug the cable. Keep the phone unlocked when capture starts.",
      commands: [`idevicepair -u ${device.id} validate`],
      ...(info?.trustDetail ? { output: info.trustDetail } : {}),
    });
  }
  devicectlProblem(listing, problems, launchDebug);

  // --- 3. target app
  if (pkgError) steps.push({ id: "app", label: "Target app selected", state: pkg ? "blocked" : "pending", detail: pkgError });
  else {
    steps.push({
      id: "app", label: "Target app selected", state: "done",
      detail: active
        ? `${pkg} (${active.ios?.devicectlAvailable ? "installation checked with devicectl" : "installation not checked: devicectl unavailable"})`
        : `${pkg} (${devicectlOk ? "installation is checked with devicectl when capture starts" : "installation cannot be checked without devicectl"})`,
    });
  }

  // --- 4. debug mode: REQUIRED on iOS, and only visible in the log
  const dmStatus = s.debugMode?.deviceId === device.id && isIosDebugStatus(s.debugMode.status) ? s.debugMode.status : null;
  const observed = active?.ios?.debug ?? (dmStatus && (!pkg || dmStatus.bundleId === pkg) ? dmStatus.observed : null);
  const label = "Firebase debug mode (required on iOS)";
  if (device.state !== "connected") {
    steps.push({ id: "debug_mode", label, state: "pending", detail: "Unknown until the iPhone is trusted" });
  } else if (!observed || observed.state === "unknown") {
    steps.push({
      id: "debug_mode", label, state: "pending",
      detail: active
        ? "Not seen yet: the SDK prints it when the app starts. Open the app on the iPhone, or relaunch it with debug mode."
        : "Unknown: iOS has no setting to read. A capture shows it when the app starts.",
    });
  } else if (observed.state === "on") {
    steps.push({
      id: "debug_mode", label, state: "warning",
      detail: `On (seen in the log${observed.pid !== null ? `, pid ${observed.pid}` : ""}): events are logged, and they also go to the production GA4 property as debug_mode events.`,
    });
  } else {
    steps.push({ id: "debug_mode", label, state: "blocked", detail: `Off for this launch${observed.pid !== null ? ` (pid ${observed.pid})` : ""}: iOS logs no events.` });
    problems.push({
      id: "ios_debug_off", severity: "warning", title: "Debug mode is off for this launch",
      body:
        "iOS prints Firebase Analytics events ONLY while the app is in debug mode. Use “Relaunch with debug mode…” in the debug mode panel " +
        "(it terminates the app and sends debug_mode events to the production GA4 property), or launch the app from Xcode with -FIRDebugEnabled.",
      ...(dmStatus?.commands.enable.length ? { commands: dmStatus.commands.enable } : {}),
    });
  }

  // --- 5. log stream
  if (active) {
    const map: Record<string, [StepState, string]> = {
      starting: ["pending", "Starting: checking the iPhone and the app, launching idevicesyslog…"],
      running: ["done", `idevicesyslog running${active.collectorPid ? ` (pid ${active.collectorPid})` : ""}${active.ios?.gaps ? ` · ${active.ios.gaps} gap${active.ios.gaps === 1 ? "" : "s"}` : ""}`],
      restarting: ["warning", `idevicesyslog exited; restarting (restart ${active.restarts})`],
      device_disconnected: ["blocked", "iPhone disconnected: waiting for it to come back"],
      stopping: ["pending", "Stopping idevicesyslog…"],
    };
    const [state, detail] = map[active.state] ?? ["pending", active.state];
    steps.push({ id: "stream", label: "Log stream active", state, detail });
    if (active.state === "device_disconnected") {
      problems.push({
        id: "disconnected", severity: "warning", title: "iPhone disconnected during capture",
        body: "Reconnect the cable and unlock the iPhone (tap Trust if it asks). The agent starts a new idevicesyslog when it is back. Records the app logs while unplugged are lost: the syslog relay sends only new records. The gap is recorded in the session.",
      });
    }
    if (active.state === "restarting" && active.lastError) {
      problems.push({ id: "restarting", severity: "warning", title: "idevicesyslog exited unexpectedly", body: active.lastError, output: active.stderrTail || undefined });
    }
    if ((active.ios?.gaps ?? 0) > 0 && active.state === "running") {
      problems.push({
        id: "ios_gaps", severity: "info", title: `${active.ios!.gaps} gap${active.ios!.gaps === 1 ? "" : "s"} in this capture`,
        body: "idevicesyslog was reconnected. Records logged between the last line received and the reconnect are not in this session; nothing is de-duplicated across connections.",
      });
    }
  } else if (ended?.state === "failed") {
    steps.push({ id: "stream", label: "Log stream active", state: "blocked", detail: "The last capture failed" });
    problems.push({
      id: "collector_failed", severity: "error", title: "Capture failed",
      body: `${ended.lastError ?? "The collector stopped."} An iOS capture changes no setting on the iPhone, so there is nothing to restore. Start the capture again once the cause is fixed.`,
      output: ended.stderrTail || undefined,
    });
  } else {
    steps.push({ id: "stream", label: "Log stream active", state: "pending", detail: "Not capturing" });
  }

  // --- 6. events parsed
  const counts = active?.counts;
  if (!counts) {
    steps.push({ id: "parsed", label: "Events parsed", state: "pending", detail: ended ? `Last capture: ${plural(ended.counts.events, "event")}` : "No capture running" });
  } else if (counts.events > 0) {
    const amb = counts.ambiguousEvents ?? 0;
    steps.push({
      id: "parsed", label: "Events parsed", state: amb > 0 ? "warning" : "done",
      detail:
        `${counts.events} event${counts.events === 1 ? "" : "s"}${counts.lastEventName ? ` · last: ${counts.lastEventName}` : ""}` +
        (amb > 0 ? ` · ${amb} ambiguous (not tied to ${pkg} by pid)` : "") +
        (counts.pendingAttribution ? ` · ${counts.pendingAttribution} waiting for their pid` : ""),
    });
    if (amb > 0) {
      problems.push({
        id: "ios_ambiguous", severity: "warning", title: `${amb} event${amb === 1 ? "" : "s"} could not be tied to ${pkg}`,
        body: "Events are attributed by pid through devicectl, never by process name (two apps can both run as the same executable). These are stored and marked “ambiguous”; check the Inspector's attribution note.",
      });
    }
  } else if (counts.rawLines > 0 || counts.pendingAttribution) {
    steps.push({
      id: "parsed", label: "Events parsed", state: "pending",
      detail:
        `${plural(counts.rawLines, "log line")} received, no ${pkg} events yet` +
        (counts.pendingAttribution ? ` (${counts.pendingAttribution} waiting for their pid to be resolved)` : "") +
        (counts.otherAppEvents ? ` (${counts.otherAppEvents} from other apps)` : "") +
        (observed?.state === "off" ? ". Debug mode is off, so none will appear." : ". Use the app on the iPhone."),
    });
  } else {
    steps.push({
      id: "parsed", label: "Events parsed", state: "pending",
      detail: observed?.state === "on" ? "No Firebase log records yet" : "No Firebase log records yet: they appear only once the app runs in debug mode",
    });
  }
}
