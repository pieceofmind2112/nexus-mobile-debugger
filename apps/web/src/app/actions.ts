/**
 * User actions. Each one calls the agent, then lets the AgentClient re-read
 * state, so the UI never shows a result the agent did not report.
 */
import { AndroidPackageSchema, IosBundleIdSchema, type CaptureStatus, type CaptureStatusInfo, type IosCaptureMode, type Platform } from "@nexus-mobile/event-engine/protocol";
import { ApiError, type Api } from "../lib/api.ts";
import type { Store } from "../lib/store.ts";
import { clearVisible, pause, restoreCleared, resume, selectSession } from "../features/live-events/stream.ts";
import { activeCaptureFor, capped, selectedDevice, selectedPlatform, type AppState } from "./state.ts";

/** What the app identifier is called on each platform. */
export const appIdLabel = (p: Platform) => (p === "ios" ? "Bundle ID" : "App package");

export function packageNameError(name: string, platform: Platform = "android"): string | null {
  const v = name.trim();
  if (platform === "ios") {
    if (v === "") return "Enter the app's bundle ID, e.g. com.example.app.";
    return IosBundleIdSchema.safeParse(v).success ? null : "Not a valid bundle ID (letters, digits and - in dot-separated parts, e.g. com.example.app).";
  }
  if (v === "") return "Enter the app's package name, e.g. com.example.app.";
  return AndroidPackageSchema.safeParse(v).success ? null : "Not a valid Android package name (letters, digits and _ in dot-separated parts, e.g. com.example.app).";
}

function withCapture(status: CaptureStatus | null, c: CaptureStatusInfo): CaptureStatus {
  const base = status ?? { captures: [], ended: [], pendingCleanups: [] };
  return { ...base, captures: [...base.captures.filter((x) => x.deviceId !== c.deviceId), c] };
}

export function createActions(deps: { store: Store<AppState>; api: Api; refresh: () => void }) {
  const { store, api, refresh } = deps;
  const set = store.set;

  function fail(action: string, e: unknown) {
    const err = e instanceof ApiError ? e : new ApiError(0, "error", e instanceof Error ? e.message : String(e));
    set((s) => ({ ...s, actionError: { action, code: err.code, message: err.message } }));
  }

  /** Re-reads the saved event ids and the run count (nav counts, bookmarks on rows). Never throws. */
  async function loadSaved() {
    try {
      const [ids, runs] = await Promise.all([api.savedEventIds(), api.savedRuns()]);
      set((s) => ({ ...s, saved: { eventIds: new Set(ids.ids), runs: runs.runs.length } }));
    } catch {
      // An older agent (no saved endpoints) or a dropped connection: keep what was shown.
    }
  }

  async function refreshDebugMode(deviceId = store.get().selectedDeviceId) {
    if (!deviceId) return;
    const dev = store.get().devices?.devices.find((d) => d.id === deviceId);
    if (!dev || dev.state !== "connected") {
      set((s) => ({ ...s, debugMode: { deviceId, status: null, error: null } }));
      return;
    }
    const pkg = store.get().packageName.trim();
    const bundleId = dev.platform === "ios" && !packageNameError(pkg, "ios") ? pkg : undefined;
    try {
      const status = await api.debugMode(deviceId, bundleId);
      set((s) => ({ ...s, debugMode: { deviceId, status, error: null } }));
    } catch (e) {
      set((s) => ({ ...s, debugMode: { deviceId, status: null, error: e instanceof Error ? e.message : String(e) } }));
    }
  }

  return {
    refreshDebugMode,

    selectDevice(id: string) {
      // The app last started on that device comes back with it (an iPhone does not inherit an Android package).
      set((s) => (s.selectedDeviceId === id ? s : { ...s, selectedDeviceId: id, packageName: s.packageByDevice[id] ?? s.packageName, debugMode: null, actionError: null }));
      void refreshDebugMode(id);
      refresh();
    },
    setPackageName(packageName: string) {
      set((s) => ({ ...s, packageName }));
    },
    setRelaunch(relaunch: boolean) {
      set((s) => ({ ...s, relaunch }));
    },
    setIosMode(iosMode: IosCaptureMode) {
      set((s) => ({ ...s, iosMode }));
    },
    dismissError() {
      set((s) => ({ ...s, actionError: null }));
    },
    selectEvent(id: string | null) {
      set((s) => (s.selectedEventId === id ? s : { ...s, selectedEventId: id }));
    },

    /**
     * iOS mode "launch_debug" relaunches the app in Firebase debug mode, which
     * sends debug_mode events to the production GA4 property: only the
     * confirmation dialog passes the acknowledgement.
     */
    async startCapture(acknowledgeProductionImpact?: true) {
      const s = store.get();
      const deviceId = s.selectedDeviceId;
      const pkg = s.packageName.trim();
      const platform = selectedPlatform(s);
      if (!deviceId || packageNameError(pkg, platform) || s.busy) return;
      if (platform === "ios" && s.iosMode === "launch_debug" && acknowledgeProductionImpact !== true) return;
      set((x) => ({ ...x, busy: "start", actionError: null, lastStop: null }));
      try {
        const r = await api.startCapture(
          deviceId,
          platform === "ios"
            ? { platform: "ios", packageName: pkg, mode: s.iosMode, ...(s.iosMode === "launch_debug" ? { acknowledgeProductionImpact: true as const } : {}) }
            : { packageName: pkg, relaunch: s.relaunch },
        );
        set((x) => ({ ...x, capture: withCapture(x.capture, r.capture), packageByDevice: { ...x.packageByDevice, [deviceId]: pkg } }));
        refresh();
      } catch (e) {
        fail("Start capture", e);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    async stopCapture(deviceId = store.get().selectedDeviceId) {
      if (!deviceId || store.get().busy === "stop") return;
      set((x) => ({ ...x, busy: "stop", actionError: null }));
      try {
        const r = await api.stopCapture(deviceId);
        set((x) => ({ ...x, lastStop: r.stopped }));
        refresh();
        void refreshDebugMode(deviceId);
      } catch (e) {
        fail("Stop capture", e);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    /**
     * Milestone 7: pause stops the device collector; the session stays open and
     * nothing logged while paused is stored. Resume restarts it in the same session.
     */
    async pauseCapture(deviceId = store.get().selectedDeviceId) {
      if (!deviceId || store.get().busy) return;
      set((x) => ({ ...x, busy: "pause", actionError: null }));
      try {
        const r = await api.pauseCapture(deviceId);
        set((x) => ({ ...x, capture: withCapture(x.capture, r.capture) }));
        refresh();
      } catch (e) {
        fail("Pause capture", e);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    async resumeCapture(deviceId = store.get().selectedDeviceId) {
      if (!deviceId || store.get().busy) return;
      set((x) => ({ ...x, busy: "resume", actionError: null }));
      try {
        const r = await api.resumeCapture(deviceId);
        set((x) => ({ ...x, capture: withCapture(x.capture, r.capture) }));
        refresh();
      } catch (e) {
        fail("Resume capture", e);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    /**
     * Debug mode sends debug_mode events to the PRODUCTION GA4 property. Only the
     * confirmation dialog calls this, after the user ticked the acknowledgement.
     */
    async enableDebugMode(acknowledgeProductionImpact: true) {
      const s = store.get();
      const deviceId = s.selectedDeviceId;
      const pkg = s.packageName.trim();
      if (!deviceId || packageNameError(pkg) || s.busy || selectedPlatform(s) !== "android") return;
      set((x) => ({ ...x, busy: "debug_enable", actionError: null }));
      try {
        const r = await api.enableDebugMode(deviceId, pkg, acknowledgeProductionImpact);
        set((x) => ({ ...x, debugMode: { deviceId, status: r.debugMode, error: null } }));
      } catch (e) {
        fail("Enable debug mode", e);
        void refreshDebugMode(deviceId);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    /**
     * iOS: relaunch the app with -FIRDebugEnabled (terminates the running app;
     * debug mode then persists in the app). Only the dialog calls this, after
     * both acknowledgements were ticked.
     */
    async iosRelaunchWithDebug(acks: { acknowledgeProductionImpact: true; acknowledgeRelaunch: true }) {
      const s = store.get();
      const deviceId = s.selectedDeviceId;
      const dev = selectedDevice(s);
      const pkg = (activeCaptureFor(s.capture, deviceId)?.packageName ?? s.packageName).trim();
      if (!deviceId || dev?.platform !== "ios" || packageNameError(pkg, "ios") || s.busy) return;
      set((x) => ({ ...x, busy: "debug_enable", actionError: null }));
      try {
        const r = await api.iosEnableDebug(deviceId, pkg, acks);
        set((x) => ({ ...x, debugMode: { deviceId, status: r.debugMode, error: null } }));
        refresh();
      } catch (e) {
        fail("Relaunch with debug mode", e);
        void refreshDebugMode(deviceId);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    /** iOS: relaunch once with -FIRDebugDisabled. On SDK 12.12.0 the next plain launch is back in debug mode. */
    async iosLaunchOnceDebugOff(acks: { acknowledgeRelaunch: true }) {
      const s = store.get();
      const deviceId = s.selectedDeviceId;
      const dev = selectedDevice(s);
      const pkg = (activeCaptureFor(s.capture, deviceId)?.packageName ?? s.packageName).trim();
      if (!deviceId || dev?.platform !== "ios" || packageNameError(pkg, "ios") || s.busy) return;
      set((x) => ({ ...x, busy: "debug_disable", actionError: null }));
      try {
        const r = await api.iosLaunchDebugOff(deviceId, pkg, acks);
        set((x) => ({ ...x, debugMode: { deviceId, status: r.debugMode, error: null } }));
        refresh();
      } catch (e) {
        fail("Launch once with debug off", e);
        void refreshDebugMode(deviceId);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    async disableDebugMode() {
      const deviceId = store.get().selectedDeviceId;
      if (!deviceId || store.get().busy || selectedPlatform(store.get()) !== "android") return;
      set((x) => ({ ...x, busy: "debug_disable", actionError: null }));
      try {
        const r = await api.disableDebugMode(deviceId);
        set((x) => ({ ...x, debugMode: { deviceId, status: r.debugMode, error: null } }));
      } catch (e) {
        fail("Disable debug mode", e);
        void refreshDebugMode(deviceId);
      } finally {
        set((x) => ({ ...x, busy: null }));
      }
    },

    /**
     * Deletes a stored session (the agent refuses with 409 while it is capturing, and with 409
     * session_saved when it is a saved run or holds saved events, unless `includeSaved`).
     * If the Live Event Stream was showing it, the stream lets go of it.
     */
    async deleteSession(sessionId: string, includeSaved = false): Promise<{ ok: true } | { ok: false; code: string; message: string; details?: unknown }> {
      try {
        await api.deleteSession(sessionId, includeSaved);
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(0, "error", e instanceof Error ? e.message : String(e));
        return { ok: false, code: err.code, message: err.message, details: err.details };
      }
      if (store.get().stream.sessionId === sessionId) {
        set((s) => ({ ...s, stream: selectSession(s.stream, null), selectedEventId: null, warnings: [] }));
        refresh();
      }
      if (includeSaved) void loadSaved();
      return { ok: true };
    },

    // --- saved events and runs (Milestone 12) ---
    loadSaved,
    /** Saves or unsaves the event; returns the new state, or an error message. */
    async toggleSavedEvent(eventId: string, save: boolean): Promise<{ ok: true } | { ok: false; message: string }> {
      try {
        if (save) await api.saveEvent(eventId);
        else await api.unsaveEvent(eventId);
      } catch (e) {
        // Unsaving something already gone is what the user wanted.
        if (!(e instanceof ApiError && e.status === 404 && !save)) return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
      set((s) => {
        const ids = new Set(s.saved?.eventIds ?? []);
        if (save) ids.add(eventId);
        else ids.delete(eventId);
        return { ...s, saved: { eventIds: ids, runs: s.saved?.runs ?? 0 } };
      });
      return { ok: true };
    },

    pauseDisplay: () => set((s) => ({ ...s, stream: pause(s.stream) })),
    // Milestone 11: the stream may have grown past the cap while frozen; trim it now.
    resumeDisplay: () => set((s) => capped({ ...s, stream: resume(s.stream) })),
    clearVisible: () => set((s) => ({ ...s, stream: clearVisible(s.stream), selectedEventId: null })),
    restoreCleared: () => set((s) => ({ ...s, stream: restoreCleared(s.stream) })),
  };
}

export type Actions = ReturnType<typeof createActions>;
