/**
 * Milestone 6 UI view models: export redaction choice (JSON and CSV), the
 * retention form, multi-select delete, the "agent restarted" notice and the
 * token refresh after a restart.
 */
import { describe, expect, test, vi } from "vitest";
import { ALL_REDACTION_RULES, DEFAULT_RETENTION, EVENT_MODEL_VERSION, type RetentionPreview, type SessionExport, type SessionSummary } from "@nexus-mobile/event-engine/protocol";
import { restartBannerText } from "../src/app/restart.ts";
import { applyMessage, dismissRestartNotice, initialState, type AppState } from "../src/app/state.ts";
import { AgentClient } from "../src/app/sync.ts";
import { CSV_COLUMNS } from "../src/features/export/csv.ts";
import { activeRules, exportFile, initialChoice, redact, toggleRule, type ExportData } from "../src/features/export/model.ts";
import { pruneSelected, selectionTotals, toggleAllOnPage, toggleSelected } from "../src/features/sessions/history.ts";
import { deleteAllConfirmed, formFromSettings, previewSummary, settingsFromForm } from "../src/features/settings/model.ts";
import { ApiError, type Api } from "../src/lib/api.ts";
import { createStore } from "../src/lib/store.ts";
import { fetchAgentToken } from "../src/lib/token.ts";
import { captureInfo, status } from "./fixtures-state.ts";
import { msg, PKG, realEvents, realEvidence } from "./helpers.ts";

const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === "object") {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

function sessionExport(): SessionExport {
  const evs = realEvents("ses_x", "evt_x").filter((e) => e.parameters.some((p) => p.name === "ga_session_id")).slice(0, 2);
  const lines = evs.flatMap((e) => realEvidence(e));
  const uniq = [...new Map(lines.map((l) => [l.rawRecordId, l])).values()];
  return {
    format: "nexus-mobile.session", formatVersion: 1, eventModelVersion: EVENT_MODEL_VERSION, exportedAt: "2026-12-03T18:00:00.000Z", agentVersion: "0.1.0",
    parserVersions: { android: "1.0.0", ios: "0.1.0" }, redaction: null,
    session: {
      id: "ses_x", device_id: evs[0].device.id, platform: "android", app_identifier: PKG, app_version: null, app_version_code: null, gmp_app_id: null,
      android_user: 0, started_at: "2026-12-03T17:15:39.000Z", ended_at: "2026-12-03T17:20:00.000Z", status: "stopped", end_reason: "user_stop",
      device_start_epoch_ms: null, collector_command: ["adb", "-s", evs[0].device.id], parser_version: "1.0.0", log_tags_before: null, log_tags_after: null, log_tags_restored: 1, cleanup_pending: 0,
    },
    device: null,
    rawRecords: uniq.map((l, i) => ({ id: l.rawRecordId, seq: i + 1, received_at: evs[0].timestamps.received, source: "logcat", raw_text: l.rawText, parse_status: l.parseStatus })),
    events: evs.map((e) => ({ event: e, typesUpgraded: false, evidence: realEvidence(e).map((l) => ({ rawRecordId: l.rawRecordId, role: l.role })) })),
    rejectedEvents: [],
    diagnostics: [],
  };
}

describe("export redaction choice", () => {
  test("off by default; switching on ticks every rule", () => {
    const c = initialChoice();
    expect(activeRules(c)).toEqual([]);
    expect(activeRules({ ...c, on: true })).toEqual(ALL_REDACTION_RULES);
  });

  test("only the ticked rules apply; the file records exactly those; the stored copy is untouched", () => {
    const x = deepFreeze(sessionExport());
    const before = JSON.stringify(x);
    const d: ExportData = { kind: "session", data: x };
    const all = redact(d, { ...initialChoice(), on: true })!;
    expect(all.byRule.ga_session_id).toBeGreaterThan(0);
    expect(all.byRule.device_serial).toBeGreaterThan(0);

    const onlySerial = redact(d, toggleRule(toggleRule({ ...initialChoice(), on: true, rules: new Set() }, "device_serial"), "device_serial") /* on, off */)!;
    expect(onlySerial).toBeNull();
    const serial = redact(d, { on: true, rules: new Set(["device_serial"]) })!;
    expect(serial.rules).toEqual(["device_serial"]);
    expect(serial.byRule.ga_session_id).toBe(0);
    const out = serial.value as SessionExport;
    expect(out.redaction).toEqual({ rules: ["device_serial"], replacements: serial.replacements });
    expect(out.session.device_id).toBe("REDACTED-DEVICE-1");
    // ga_session_id values stay as logged when that rule is not ticked.
    const sid = (x.events[0].event.parameters.find((p) => p.name === "ga_session_id")!).rawValue;
    expect(JSON.stringify(out)).toContain(sid);
    expect(JSON.stringify(x)).toBe(before);
    // Rules are recorded in canonical order even when ticked in another order.
    expect(redact(d, { on: true, rules: new Set(["user_id", "gmp_app_id"]) })!.rules).toEqual(["gmp_app_id", "user_id"]);
  });

  test("CSV: the same choice, the rules in the last column, a -redacted name", () => {
    const events = deepFreeze(realEvents("ses_c", "evt_c").slice(0, 5));
    const d: ExportData = { kind: "csv", sessionId: "ses_c", events, filtered: true };
    const plain = exportFile(d, null);
    expect(plain.name).toBe("nexus-mobile-events-ses_c-filtered.csv");
    expect(CSV_COLUMNS.at(-1)).toBe("redaction_rules");
    const header = plain.text.slice(1).split("\r\n")[0];
    expect(header.endsWith('"redaction_rules"')).toBe(true);
    expect(plain.text.split("\r\n")[1].endsWith('""')).toBe(true);
    const red = redact(d, { on: true, rules: new Set(["device_serial", "ga_session_id"]) });
    const f = exportFile(d, red);
    expect(f.name).toBe("nexus-mobile-events-ses_c-filtered-redacted.csv");
    const rows = f.text.split("\r\n").slice(1, -1);
    for (const r of rows) expect(r.endsWith('"ga_session_id,device_serial"')).toBe(true);
    expect(f.text).not.toContain("R5CR206FTHB");
    expect(events[0].device.id).toBe("R5CR206FTHB");
  });
});

describe("retention form", () => {
  const form = (over: Partial<ReturnType<typeof formFromSettings>> = {}) => ({ ...formFromSettings(DEFAULT_RETENTION), ...over });

  test("empty fields are no limit; whole numbers only; nothing is rounded", () => {
    expect(settingsFromForm(form())).toEqual({ ok: true, settings: DEFAULT_RETENTION });
    expect(settingsFromForm(form({ maxAgeDays: "30", maxSessions: " 100 " }))).toEqual({ ok: true, settings: { ...DEFAULT_RETENTION, maxAgeDays: 30, maxSessions: 100 } });
    expect(["1.5", "-3", "0", "abc", "1e3", "3651"].filter((bad) => settingsFromForm(form({ maxAgeDays: bad })).ok)).toEqual([]);
  });

  test("automatic runs need a limit", () => {
    expect(settingsFromForm(form({ enabled: true }))).toMatchObject({ ok: false, errors: { enabled: expect.stringMatching(/at least one limit/) } });
  });

  test("preview summary", () => {
    const p = (candidates: number, skipped = 0): RetentionPreview => ({
      settings: { ...DEFAULT_RETENTION, maxSessions: 1 }, evaluatedAt: "", databaseFileBytes: 1,
      candidates: Array.from({ length: candidates }, (_, i) => ({ sessionId: `s${i}`, startedAt: "", importedAt: null, deviceId: "d", appIdentifier: PKG, platform: "android", status: "stopped", events: 2, rawLines: 3, dataBytes: 10, reasons: ["count"] })),
      skippedActive: Array.from({ length: skipped }, (_, i) => ({ sessionId: `a${i}`, startedAt: "", importedAt: null, deviceId: "d", appIdentifier: PKG, platform: "android", status: "running", events: 0, rawLines: 0, dataBytes: 0, reasons: ["count"] })),
      totals: { sessions: candidates + 1 + skipped, keptSessions: 1 + skipped, dataBytes: 0, deleteDataBytes: candidates * 10, deleteEvents: candidates * 2, deleteRawLines: candidates * 3 },
    });
    expect(previewSummary(p(2))).toMatch(/^A run now deletes 2 of 3 sessions \(4 events, 6 raw lines/);
    expect(previewSummary(p(0, 1))).toMatch(/Nothing to delete now: 1 capturing session matches a limit and is kept regardless/);
    expect(previewSummary({ ...p(0), settings: DEFAULT_RETENTION })).toMatch(/No limit is set/);
  });

  test("delete all needs the exact phrase", () => {
    expect(deleteAllConfirmed("delete all local data")).toBe(true);
    expect(deleteAllConfirmed(" Delete all local data ")).toBe(true);
    expect(deleteAllConfirmed("delete all")).toBe(false);
  });
});

describe("multi-select delete", () => {
  const s = (id: string, st: SessionSummary["status"] = "stopped") => ({ id, status: st, event_count: 2, raw_count: 10, diagnostic_count: 1, rejected_count: 0 }) as SessionSummary;
  const sessions = [s("a"), s("b"), s("live", "running"), s("c")];

  test("a capturing session cannot be selected, and select-all skips it", () => {
    const all = toggleAllOnPage(new Set(), sessions, null);
    expect([...all].sort()).toEqual(["a", "b", "c"]);
    expect(toggleAllOnPage(all, sessions, null).size).toBe(0);
    // A session whose capture started after it was picked drops out.
    const cap = status([captureInfo({ sessionId: "b", state: "running" })]);
    expect([...pruneSelected(new Set(["a", "b"]), sessions, cap)]).toEqual(["a"]);
    expect([...pruneSelected(toggleSelected(new Set(["a"]), "zzz"), sessions, null)]).toEqual(["a"]);
  });

  test("totals for the confirmation", () => {
    expect(selectionTotals(new Set(["a", "c"]), sessions)).toEqual({ sessions: 2, events: 4, rawLines: 20, diagnostics: 2, rejected: 0 });
  });
});

describe("agent restart notice", () => {
  const hello = (startedAt: string, recoveredSessions?: unknown[]) =>
    msg({ type: "hello", payload: { protocolVersion: 1, agentVersion: "0.1.0", agentStartedAt: startedAt, ...(recoveredSessions ? { recoveredSessions } : {}) } } as never);
  const rec = { sessionId: "ses_old", deviceId: "R5CR206FTHB", platform: "android", previousStatus: "running", endedAt: "2026-12-03T17:00:00.000Z", endReason: "agent_exited_without_stopping" };

  test("first hello without recovery: no notice; a new agentStartedAt: notice with the token change", () => {
    let s = applyMessage(initialState(), hello("2026-12-03T17:00:00.000Z"));
    expect(s.agentRestart).toBeNull();
    s = { ...s, tokenRenewed: true };
    s = applyMessage(s, hello("2026-12-03T17:05:00.000Z", [rec]));
    expect(s.agentRestart).toEqual({ previousStartedAt: "2026-12-03T17:00:00.000Z", startedAt: "2026-12-03T17:05:00.000Z", tokenChanged: true, recoveredSessions: [rec] });
    expect(s.tokenRenewed).toBe(false);
    const t = restartBannerText(s.agentRestart!);
    expect(t.headline).toMatch(/restarted at .* with a new token\. This page picked up the new token and reconnected\./);
    expect(t.details.join(" ")).toMatch(/1 capture was still running.*aborted.*log tags are restored/);
    // A reconnect to the same agent keeps the notice; dismiss hides it for that start only.
    s = applyMessage(s, hello("2026-12-03T17:05:00.000Z", [rec]));
    expect(s.agentRestart?.tokenChanged).toBe(true);
    s = dismissRestartNotice(s);
    expect(applyMessage(s, hello("2026-12-03T17:05:00.000Z", [rec])).agentRestart).toBeNull();
  });

  test("a page opened after a crash recovery is told which sessions were closed", () => {
    const s = applyMessage(initialState(), hello("2026-12-03T17:05:00.000Z", [rec]));
    expect(s.agentRestart).toMatchObject({ previousStartedAt: null, tokenChanged: false });
    expect(restartBannerText(s.agentRestart!).headline).toMatch(/started at .* after a previous agent stopped without closing its captures/);
  });

  test("sessions.deleted: the Live stream drops a deleted session; lists are told to re-read", () => {
    const events = realEvents("ses_a");
    let s: AppState = initialState();
    s = applyMessage(s, msg({ type: "event.created", payload: events[0] }));
    expect(s.stream.sessionId).toBe("ses_a");
    const other = applyMessage(s, msg({ type: "sessions.deleted", payload: { ids: ["ses_b"], all: false, trigger: "bulk" } }));
    expect(other.stream.sessionId).toBe("ses_a");
    expect(other.sessionsChangedAt).not.toBeNull();
    expect(applyMessage(s, msg({ type: "sessions.deleted", payload: { ids: ["ses_a"], all: false, trigger: "retention" } })).stream.sessionId).toBeNull();
    expect(applyMessage(s, msg({ type: "sessions.deleted", payload: { ids: [], all: true, trigger: "delete_all" } })).stream.sessionId).toBeNull();
  });

  test("the restart banner stops linking to a recovered session once it is deleted", () => {
    let s = applyMessage(initialState(), hello("2026-12-03T17:05:00.000Z", [rec, { ...rec, sessionId: "ses_other" }]));
    s = applyMessage(s, msg({ type: "sessions.deleted", payload: { ids: ["ses_old"], all: false, trigger: "retention" } }));
    expect(s.agentRestart?.recoveredSessions.map((r) => r.sessionId)).toEqual(["ses_other"]);
    s = applyMessage(s, msg({ type: "sessions.deleted", payload: { ids: [], all: true, trigger: "delete_all" } }));
    expect(s.agentRestart?.recoveredSessions).toEqual([]);
  });
});

describe("token refresh after an agent restart (WebSocket reconnect)", () => {
  class Sock extends EventTarget {
    readyState = 1;
    readonly protocols: string[];
    constructor(_url: string, protocols: string[]) {
      super();
      this.protocols = protocols;
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      queueMicrotask(() => this.dispatchEvent(new Event("close")));
    }
  }

  function setup(newToken: string | null) {
    const store = createStore<AppState>(initialState({ packageName: PKG }));
    const sockets: Sock[] = [];
    let valid = "old";
    let used = "old";
    const api = {
      devices: async () => ({ status: "no_device", adb: { available: true, path: "/a", version: "1" }, devices: [] }),
      captureStatus: async () => {
        if (used !== valid) throw new ApiError(401, "unauthorized", "missing or invalid agent token");
        return status();
      },
      sessions: async () => ({ sessions: [] }),
    } as unknown as Api;
    const tokens: string[] = [];
    const client = new AgentClient({
      store, api, token: "old", wsUrl: "ws://x/api/ws", batchMs: 0,
      createSocket: (u, p) => {
        const s = new Sock(u, p);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      refreshToken: async () => newToken,
      onTokenChanged: (t) => {
        tokens.push(t);
        used = t;
      },
    });
    return { store, client, sockets, tokens, restart: () => (valid = "new") };
  }

  test("a refused token is replaced by the one in the agent's index page, and the socket reconnects with it", async () => {
    const t = setup("new");
    t.client.start();
    t.restart();
    t.sockets[0].close();
    await vi.waitFor(() => expect(t.sockets).toHaveLength(2));
    expect(t.tokens).toEqual(["new"]);
    expect(t.sockets[1].protocols).toEqual(["nexus-mobile.v1", "nexus-mobile.token.new"]);
    expect(t.store.get().tokenRenewed).toBe(true);
    t.client.stop();
  });

  test("no new token in the page (or the same one): ask for a reload, as before", async () => {
    for (const next of [null, "old"]) {
      const t = setup(next);
      t.client.start();
      t.restart();
      t.sockets[0].close();
      await vi.waitFor(() => expect(t.store.get().connection.kind).toBe("auth_failed"));
      expect(t.sockets).toHaveLength(1);
    }
  });

  test("fetchAgentToken reads the token from the index page and nothing else", async () => {
    const page = (html: string, ok = true) => (async () => ({ ok, text: async () => html })) as unknown as typeof fetch;
    expect(await fetchAgentToken(page('<meta name="nexus-mobile-agent-token" content="abc_DEF-123" />'))).toBe("abc_DEF-123");
    expect(await fetchAgentToken(page('<meta name="nexus-mobile-agent-token" content="" />'))).toBeNull();
    expect(await fetchAgentToken(page("The web UI is not built.", false))).toBeNull();
    expect(await fetchAgentToken((async () => Promise.reject(new Error("offline"))) as unknown as typeof fetch)).toBeNull();
  });
});
