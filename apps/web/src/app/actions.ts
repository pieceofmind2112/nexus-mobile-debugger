/**
 * User actions. Each one calls the agent, then lets the AgentClient re-read
 * state, so the UI never shows a result the agent did not report.
 */
import { AppIdentifierSchema, type CaptureStatus, type CaptureStatusInfo } from "@ga4md/event-engine/protocol";
import { ApiError, type Api } from "../lib/api.ts";
import type { Store } from "../lib/store.ts";
import { clearVisible, pause, restoreCleared, resume, selectSession } from "../features/live-events/stream.ts";
import type { AppState } from "./state.ts";

export function packageNameError(name: string): string | null {
  if (name.trim() === "") return "Enter the app's package name, e.g. com.example.app.";
  const r = AppIdentifierSchema.safeParse(name.trim());
  return r.success ? null : "Not a valid Android package name (letters, digits and _ in dot-separated parts, e.g. com.example.app).";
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

  async function refreshDebugMode(deviceId = store.get().selectedDeviceId) {
    if (!deviceId) return;
    const dev = store.get().devices?.devices.find((d) => d.id === deviceId);
    if (!dev || dev.state !== "connected") {
      set((s) => ({ ...s, debugMode: { deviceId, status: null, error: null } }));
      return;
    }
    try {
      const status = await api.debugMode(deviceId);
      set((s) => ({ ...s, debugMode: { deviceId, status, error: null } }));
    } catch (e) {
      set((s) => ({ ...s, debugMode: { deviceId, status: null, error: e instanceof Error ? e.message : String(e) } }));
    }
  }

  return {
    refreshDebugMode,

    selectDevice(id: string) {
      set((s) => (s.selectedDeviceId === id ? s : { ...s, selectedDeviceId: id, debugMode: null, actionError: null }));
      void refreshDebugMode(id);
      refresh();
    },
    setPackageName(packageName: string) {
      set((s) => ({ ...s, packageName }));
    },
    setRelaunch(relaunch: boolean) {
      set((s) => ({ ...s, relaunch }));
    },
    dismissError() {
      set((s) => ({ ...s, actionError: null }));
    },
    selectEvent(id: string | null) {
      set((s) => (s.selectedEventId === id ? s : { ...s, selectedEventId: id }));
    },

    async startCapture() {
      const s = store.get();
      const deviceId = s.selectedDeviceId;
      const pkg = s.packageName.trim();
      if (!deviceId || packageNameError(pkg) || s.busy) return;
      set((x) => ({ ...x, busy: "start", actionError: null, lastStop: null }));
      try {
        const r = await api.startCapture(deviceId, pkg, s.relaunch);
        set((x) => ({ ...x, capture: withCapture(x.capture, r.capture) }));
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
     * Debug mode sends debug_mode events to the PRODUCTION GA4 property. Only the
     * confirmation dialog calls this, after the user ticked the acknowledgement.
     */
    async enableDebugMode(acknowledgeProductionImpact: true) {
      const s = store.get();
      const deviceId = s.selectedDeviceId;
      const pkg = s.packageName.trim();
      if (!deviceId || packageNameError(pkg) || s.busy) return;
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

    async disableDebugMode() {
      const deviceId = store.get().selectedDeviceId;
      if (!deviceId || store.get().busy) return;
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
     * Deletes a stored session (the agent refuses with 409 while it is capturing).
     * If the Live Event Stream was showing it, the stream lets go of it.
     */
    async deleteSession(sessionId: string): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
      try {
        await api.deleteSession(sessionId);
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError(0, "error", e instanceof Error ? e.message : String(e));
        return { ok: false, code: err.code, message: err.message };
      }
      if (store.get().stream.sessionId === sessionId) {
        set((s) => ({ ...s, stream: selectSession(s.stream, null), selectedEventId: null, warnings: [] }));
        refresh();
      }
      return { ok: true };
    },

    pauseDisplay: () => set((s) => ({ ...s, stream: pause(s.stream) })),
    resumeDisplay: () => set((s) => ({ ...s, stream: resume(s.stream) })),
    clearVisible: () => set((s) => ({ ...s, stream: clearVisible(s.stream), selectedEventId: null })),
    restoreCleared: () => set((s) => ({ ...s, stream: restoreCleared(s.stream) })),
  };
}

export type Actions = ReturnType<typeof createActions>;
