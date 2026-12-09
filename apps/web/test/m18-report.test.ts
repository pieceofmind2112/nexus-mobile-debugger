/**
 * Milestone 18: the QA report's model. Events are the redacted Galaxy S21
 * capture, parsed by the real event-engine code; QA, sequence results and
 * comparisons are computed by the same functions the agent uses. Events a test
 * changes are DERIVED; made-up events and comparisons are SYNTHETIC.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ALL_REDACTION_RULES,
  compareRuns,
  defaultRuleSet,
  evaluateEvents,
  evaluateSequence,
  newSequence,
  summarize,
  type NormalizedEvent,
  type RuleSet,
  type RunComparison,
  type Sequence,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import {
  buildReport,
  currentQa,
  DISCLAIMER,
  eventsByName,
  frozenQa,
  MAX_APPENDIX_EVENTS,
  MAX_DIFFERENCE_ROWS,
  MAX_REVIEWER_NAME,
  MAX_REVIEWER_NOTES,
  reportFileName,
  comparisonChoices,
  printState,
  reportBlocked,
  STOP_TO_REPORT,
  toggleSequence,
  durationWords,
  deviceTimeText,
  type ReportInput,
} from "../src/features/report/model.ts";
import { href, navSection, parseRoute } from "../src/app/route.ts";
import { loadPrefs, loadReportReviewer, MAX_REPORT_REVIEWER, parseReportReviewer, savePrefs, saveReportReviewer } from "../src/lib/prefs.ts";
import { PREFS_KEY } from "../src/lib/storage-keys.ts";
import { PKG, realEvents } from "./helpers.ts";

const SERIAL = "R5CR206FTHB";

/** `focus lost` is not an allowed appstate (one fail); ga_screen's type cannot be checked from log text (not checkable). */
const RULES: RuleSet = {
  ...defaultRuleSet(PKG),
  events: [
    { eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] },
    { eventName: "screen_view", parameters: [{ name: "ga_screen", type: "string" }] },
  ],
};

const EVENTS = realEvents();
const RESULTS = evaluateEvents(EVENTS, RULES);

const SESSION: SessionSummary = {
  id: "ses_a",
  device_id: SERIAL,
  platform: "android",
  app_identifier: PKG,
  app_version: "2026.6.1",
  app_version_code: "422",
  started_at: "2026-12-03T17:15:00.000Z",
  ended_at: "2026-12-03T17:20:00.000Z",
  status: "stopped",
  end_reason: "user",
  parser_version: "test",
  collector_command: [],
  device_model: "SM-G991U1",
  device_os_version: "Android 15",
  event_count: EVENTS.length,
  rejected_count: 0,
  raw_count: 0,
  diagnostic_count: 0,
  imported_at: null,
} as SessionSummary;

const stored = (s: Sequence, id = "seq_1"): StoredSequence => ({ id, revision: 1, createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T10:00:00.000Z", sequence: s });

/** The S21 journey, order only. */
const JOURNEY: Sequence = {
  ...newSequence(PKG, "Featured → Cowz World"),
  strict: false,
  steps: [
    { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] },
    { eventName: "element_click", conditions: [{ parameter: "name", check: "equals", value: "cowz_world" }] },
    { eventName: "cowz_world_start" },
    { eventName: "cowz_world_character_select" },
  ],
};

function input(over: Partial<ReportInput> = {}): ReportInput {
  return {
    session: SESSION,
    run: null,
    events: EVENTS,
    qa: currentQa({ results: RESULTS, summary: summarize(RESULTS, EVENTS.length), ruleSetRevision: 3 }),
    sequences: [],
    comparison: null,
    appendix: false,
    redactionRules: [...ALL_REDACTION_RULES],
    reviewer: { verdict: null, name: "", notes: "" },
    agentVersion: "0.18.0",
    generatedAt: new Date(2026, 11, 9, 14, 30),
    ...over,
  };
}

/** DERIVED: the capture without its element_click, and with another cdn time. */
function derivedRun(): NormalizedEvent[] {
  return realEvents("ses_b", "evt_b")
    .filter((e) => e.eventName !== "element_click")
    .map((e) => (e.eventName === "cdn_files_parsed" ? { ...e, parameters: e.parameters.map((p) => (p.name === "time" ? { ...p, rawValue: "1.250" } : p)) } : e));
}

describe("events by name", () => {
  test("one row per name, worst first, distinct findings counted by event", () => {
    const rows = eventsByName(EVENTS, RESULTS);
    expect(rows.reduce((a, r) => a + r.count, 0)).toBe(EVENTS.length);
    expect(rows[0]).toMatchObject({ eventName: "appstate", count: 4, status: "fail", statusLabel: "fail" });
    expect(rows[0].findings[0]).toMatchObject({ status: "fail", count: 1, text: "parameter state: logged text is not one of the 2 allowed values (exact, case-sensitive)" });
    // Two appstate events are possible duplicates of each other: one distinct finding, 2 events.
    expect(rows[0].findings.find((f) => f.status === "warning")).toMatchObject({ count: 2 });
    expect(rows.find((r) => r.eventName === "screen_view")).toMatchObject({ status: "not_checkable", statusLabel: "not checkable", count: 6 });
    const clean = rows.filter((r) => r.status === "pass");
    expect(clean.length).toBeGreaterThan(0);
    expect(clean.every((r) => r.statusLabel === "no findings" && r.findings.length === 0)).toBe(true);
    const names = clean.map((r) => r.eventName);
    expect(names).toEqual([...names].sort());
    const order = { fail: 0, warning: 1, not_checkable: 2, pass: 3 };
    expect(rows.map((r) => order[r.status])).toEqual(rows.map((r) => order[r.status]).sort());
  });

  test("an event whose only results are not checkable is not 'no findings'", () => {
    const sv = EVENTS.filter((e) => e.eventName === "screen_view");
    const rows = eventsByName(sv, evaluateEvents(sv, RULES));
    expect(rows).toEqual([expect.objectContaining({ eventName: "screen_view", status: "not_checkable" })]);
  });
});

describe("the summary", () => {
  test("counts fail, warning and not checkable on their own; no pass rate or launch wording anywhere", () => {
    const run = derivedRun();
    const base = { events: EVENTS, findings: RESULTS.filter((r) => r.status !== "pass"), app: { version: "2026.6.1", versionCode: "422" } };
    const comparison = compareRuns(base, { events: run, findings: [], app: { version: "2026.6.1", versionCode: "422" } });
    const m = buildReport(
      input({
        appendix: true,
        sequences: [{ sequence: stored({ ...JOURNEY, strict: true }), result: evaluateSequence(EVENTS, { ...JOURNEY, strict: true }) }],
        comparison: { reference: { id: "run_a", name: "Run A", isBaseline: true }, comparison },
        reviewer: { verdict: "approved", name: "QA", notes: "ok" },
      }),
    );
    const stats = Object.fromEntries(m.stats.map((s) => [s.label, s.value]));
    expect(stats).toEqual({ "Events captured": "26", "Event names": String(m.byName.length), "Events with findings": "3", Fail: "1", Warning: "2", "Not checkable": "5" });
    expect(m.stats.find((s) => s.label === "Not checkable")?.tone).toBe("info");
    const all = JSON.stringify(m);
    for (const word of [/pass rate/i, /\bReady\b/, /Launch/i, /%/]) expect(all).not.toMatch(word);
    expect(m.disclaimer).toBe(DISCLAIMER);
  });

  test("names the QA source: a run's frozen QA, or the app's current rules", () => {
    expect(buildReport(input()).qaSource).toBe("QA with the app's current rules (revision 3).");
    expect(buildReport(input({ qa: currentQa({ results: [], summary: summarize([], 26), ruleSetRevision: null }) })).qaSource).toBe(
      "QA with the app's current rules (default rules).",
    );
    const frozen = frozenQa({ findings: RESULTS, summary: summarize(RESULTS, 26), ruleSetRevision: 2, computedAt: "2026-12-08T12:00:00.000Z" });
    expect(frozen.results.every((r) => r.status !== "pass")).toBe(true);
    const m = buildReport(input({ qa: frozen, run: { id: "run_a", name: "S21 A", savedAt: "2026-12-08T12:00:00.000Z", isBaseline: true } }));
    expect(m.qaSource).toMatch(/^QA frozen when the run was saved \(rules revision 2, .+\)\.$/);
    expect(m.subtitle).toBe("S21 A");
    expect(m.facts.find((f) => f.label === "Saved run")?.value).toMatch(/^S21 A \(baseline\), saved /);
  });

  test("the header names the app, version, device and times, with the zone", () => {
    const m = buildReport(input({ redactionRules: [] }));
    const f = Object.fromEntries(m.facts.map((x) => [x.label, x.value]));
    expect(f).toMatchObject({ App: PKG, "App version": "2026.6.1 (422)", Platform: "Android 15", Device: "SM-G991U1", "Device id": SERIAL, "Events captured": "26", "Captured time": "5 min 00 s" });
    expect(f["Capture start"]).toMatch(/2026/);
    expect(m.generated).toMatch(/^Generated .+ by Nexus Mobile 0\.18\.0$/);
    expect(m.subtitle).toMatch(/^SM-G991U1 · /);
  });
});

describe("sequences", () => {
  test("strict: matched steps with their device time, unexpected events summarised by name", () => {
    const strict = { ...JOURNEY, strict: true, ignoredEvents: [] };
    const m = buildReport(input({ sequences: [{ sequence: stored(strict), result: evaluateSequence(EVENTS, strict) }] }));
    const b = m.sequences[0];
    expect(b).toMatchObject({ name: "Featured → Cowz World", mode: "strict" });
    // Milestone 19: the step text is the app's `conditionText` (values quoted).
    expect(b.steps[0]).toBe('screen_view · ga_screen = "menu_featured"');
    const a = b.attempts[0];
    expect(a.status).toBe("failed");
    expect(a.steps.every((s) => s.status === "matched" && s.time !== null)).toBe(true);
    expect(a.findings).toHaveLength(1);
    expect(a.findings[0]).toMatch(/^\d+ unexpected events: .+ ×\d/);
    expect(m.statLines[0]).toBe("1 sequence · 1 attempt: 0 passed, 1 failed");
  });

  test("order only: passed; a step never logged is missing; a capture still open prints missing, never waiting", () => {
    const passed = buildReport(input({ sequences: [{ sequence: stored(JOURNEY), result: evaluateSequence(EVENTS, JOURNEY) }] })).sequences[0];
    expect(passed.attempts[0]).toMatchObject({ status: "passed", findings: [] });
    const longer: Sequence = { ...JOURNEY, steps: [...JOURNEY.steps, { eventName: "purchase", label: "Buy" }] };
    const missing = buildReport(input({ sequences: [{ sequence: stored(longer), result: evaluateSequence(EVENTS, longer) }] })).sequences[0];
    expect(missing.attempts[0].findings).toEqual(["Step 5 (Buy) missing"]);
    const open = buildReport(input({ sequences: [{ sequence: stored(longer), result: evaluateSequence(EVENTS, longer, { open: true }) }] })).sequences[0];
    expect(open.attempts[0]).toMatchObject({ status: "failed", findings: ["Step 5 (Buy) missing"] });
    expect(JSON.stringify(open)).not.toContain("waiting");
  });

  test("out of order (DERIVED: two steps swapped) and no attempt at all", () => {
    const swapped = EVENTS.map((e) =>
      e.eventName === "cowz_world_start" ? { ...e, eventName: "cowz_world_character_select" } : e.eventName === "cowz_world_character_select" ? { ...e, eventName: "cowz_world_start" } : e,
    );
    const b = buildReport(input({ events: swapped, sequences: [{ sequence: stored(JOURNEY), result: evaluateSequence(swapped, JOURNEY) }] })).sequences[0];
    expect(b.attempts[0].findings).toEqual(["Step 3 (cowz_world_start) out of order: logged after a later step"]);
    const none: Sequence = { ...JOURNEY, steps: [{ eventName: "purchase" }, { eventName: "screen_view" }] };
    const n = buildReport(input({ sequences: [{ sequence: stored(none), result: evaluateSequence(EVENTS, none) }] })).sequences[0];
    expect(n.attempts).toEqual([]);
    expect(n.noAttempt).toBe("Step 1 (purchase) never appeared; step 2 (screen_view) appeared 6 times.");
  });

  test("at most five sequences", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ sequence: stored(JOURNEY, `seq_${i}`), result: evaluateSequence(EVENTS, JOURNEY) }));
    expect(buildReport(input({ sequences: many })).sequences).toHaveLength(5);
  });
});

describe("comparison", () => {
  const base = { events: EVENTS, findings: [], app: { version: "2026.6.1", versionCode: "422" } };

  test("counts by kind, the rows with both values, the method and the volatile note", () => {
    const comparison = compareRuns(base, { events: derivedRun(), findings: [], app: { version: "2026.6.1", versionCode: "422" } });
    const c = buildReport(input({ redactionRules: [], comparison: { reference: { id: "run_a", name: "Run A", isBaseline: true }, comparison } })).comparison;
    expect(c).not.toBeNull();
    expect(c?.against).toBe("Run A (baseline)");
    expect(c?.counts).toEqual([
      { label: "Missing event", count: 1, tone: "error" },
      { label: "Changed value", count: 1, tone: "warn" },
    ]);
    expect(c?.rows.find((r) => r.kind === "Changed value")).toMatchObject({ event: "cdn_files_parsed #1", parameter: "time", after: "1.250" });
    expect(c?.method).toBe("Events matched by sequence alignment, with moved events paired.");
    expect(c?.volatile).toMatch(/volatile parameters skipped/);
    expect(c?.banner).toBeNull();
    expect(buildReport(input({ comparison: { reference: { id: "run_a", name: "Run A", isBaseline: true }, comparison } })).statLines).toEqual(["2 differences against “Run A (baseline)”"]);
  });

  test("the version banner when the app versions differ (reference wording when it is not the baseline)", () => {
    const comparison = compareRuns(base, { events: derivedRun(), findings: [], app: { version: "2026.7.0", versionCode: "430" } });
    const c = buildReport(input({ comparison: { reference: { id: "run_x", name: "Run X", isBaseline: false }, comparison } })).comparison;
    expect(c?.banner).toMatch(/^Different app versions: reference 2026\.6\.1 \(422\), this run 2026\.7\.0 \(430\)\./);
    expect(c?.against).toBe("Run X");
  });

  test("at most 200 difference rows, then a count of the rest (SYNTHETIC comparison)", () => {
    const one = compareRuns(base, { events: derivedRun(), findings: [], app: base.app });
    const d = one.differences[0];
    const big: RunComparison = { ...one, differences: Array.from({ length: 250 }, (_, i) => ({ ...d, key: `x #${i + 1}` })) };
    const c = buildReport(input({ comparison: { reference: { id: "run_a", name: "Run A", isBaseline: true }, comparison: big } })).comparison;
    expect(c?.rows).toHaveLength(MAX_DIFFERENCE_ROWS);
    expect(c?.more).toBe(50);
    expect(c?.total).toBe(250);
  });
});

describe("appendix", () => {
  test("off by default; every event with its parameters as logged when on", () => {
    expect(buildReport(input()).appendix).toBeNull();
    const a = buildReport(input({ appendix: true, redactionRules: [] })).appendix;
    expect(a?.events).toHaveLength(26);
    expect(a?.note).toBeNull();
    const app = a?.events.find((e) => e.name === "appstate");
    expect(app?.parameters.find((p) => p.name === "ga_screen")).toEqual({ name: "ga_screen", shortName: "_sn", rawValue: "menu_featured", type: "unknown" });
  });

  test("at most 2,000 events, with a note (SYNTHETIC copies)", () => {
    const many = Array.from({ length: MAX_APPENDIX_EVENTS + 1 }, (_, i) => ({ ...EVENTS[i % EVENTS.length], id: `evt_syn_${i}` }));
    const a = buildReport(input({ events: many, qa: currentQa({ results: [], summary: summarize([], many.length), ruleSetRevision: null }), appendix: true })).appendix;
    expect(a?.events).toHaveLength(MAX_APPENDIX_EVENTS);
    expect(a?.note).toBe("Appendix limited to the first 2,000 of 2,001 events. Use Export CSV for all of them.");
  });
});

describe("redaction", () => {
  test("one redactor across the report: the same id is replaced the same way in the header and the appendix", () => {
    // DERIVED: the fixture's app id is already redacted, so another one; and a parameter that logged it with the device serial.
    const gmp = "1:123456789012:android:abcdef0123456789";
    const events = EVENTS.map((e, i) => {
      const x = { ...e, app: { ...e.app, gmpAppId: gmp } };
      return i === 3 ? { ...x, parameters: [...e.parameters, { name: "debug_ids", rawValue: `${gmp} ${SERIAL}`, type: "unknown" as const, typeSource: "log_text" as const }] } : x;
    });
    const before = JSON.stringify(events);
    const m = buildReport(input({ events, appendix: true }));
    const f = Object.fromEntries(m.facts.map((x) => [x.label, x.value]));
    expect(f["Device id"]).toBe("REDACTED-DEVICE-1");
    expect(f["Firebase app id"]).not.toBe(gmp);
    const p = m.appendix?.events[3].parameters.at(-1);
    expect(p?.rawValue).toBe(`${f["Firebase app id"]} REDACTED-DEVICE-1`);
    expect(JSON.stringify(m)).not.toContain(SERIAL);
    expect(JSON.stringify(m)).not.toContain(gmp);
    expect(m.redaction.on).toBe(true);
    expect(m.redaction.text).toMatch(/^Redacted: gmp_app_id, uuid, ga_session_id, instance_ids, device_serial, user_id · \d+ replacements$/);
    expect(JSON.stringify(events)).toBe(before);
  });

  test("rules are listed in the table's order; off says Not redacted and keeps values as logged", () => {
    expect(buildReport(input({ redactionRules: ["device_serial", "gmp_app_id"] })).redaction.text).toMatch(/^Redacted: gmp_app_id, device_serial · /);
    const off = buildReport(input({ redactionRules: [], appendix: true }));
    expect(off.redaction).toMatchObject({ on: false, text: "Not redacted: contains identifiers as logged", replacements: 0, rules: [] });
    expect(off.facts.find((x) => x.label === "Device id")?.value).toBe(SERIAL);
  });

  test("comparison values are redacted as the export redacts that parameter (SYNTHETIC differences)", () => {
    const one = compareRuns({ events: EVENTS, findings: [] }, { events: derivedRun(), findings: [] });
    const d = one.differences.find((x) => x.kind === "changed_value");
    if (!d) throw new Error("no changed value");
    const differences = [
      { ...d, parameter: "ga_session_id", before: "1764782140", after: "1764790000" },
      { ...d, parameter: "uid", before: "d2f1e0c4-1111-4a2b-9c3d-0123456789ab", after: "time 1.250" },
      { ...d, kind: "moved_event" as const, parameter: null, before: "watch_progress #2", after: "watch_progress #3" },
    ];
    const c = buildReport(input({ comparison: { reference: { id: "r", name: "A", isBaseline: true }, comparison: { ...one, differences } } })).comparison;
    expect(c?.rows[0]).toMatchObject({ before: "1000000001", after: "1000000002" });
    expect(c?.rows[1]).toMatchObject({ before: "00000000-0000-4000-8000-000000000001", after: "time 1.250" });
    expect(c?.rows[2]).toMatchObject({ before: "watch_progress #2", after: "watch_progress #3", finding: false });
  });

  test("finding rows are marked, so the page prints them as sentences (SYNTHETIC differences)", () => {
    const one = compareRuns({ events: EVENTS, findings: [] }, { events: derivedRun(), findings: [] });
    const d = one.differences[0];
    const differences = [
      { ...d, kind: "finding_added" as const, parameter: null, before: null, after: "warning: possible duplicate" },
      { ...d, kind: "finding_resolved" as const, parameter: null, before: "fail: missing ga_screen", after: null },
      { ...d, kind: "changed_value" as const, parameter: "time", before: "0.933", after: "1.145" },
    ];
    const c = buildReport(input({ comparison: { reference: { id: "r", name: "A", isBaseline: true }, comparison: { ...one, differences } } })).comparison;
    expect(c?.rows.map((r) => r.finding)).toEqual([true, true, false]);
  });
});

describe("print formats", () => {
  test("durations in words, never a clock-like 8:25", () => {
    expect(durationWords(505_000)).toBe("8 min 25 s");
    expect(durationWords(55_400)).toBe("55 s");
    expect(durationWords(3_725_000)).toBe("1 h 02 min 05 s");
    expect(durationWords(-5)).toBe("0 s");
  });

  test("device times in one shape on both platforms, in the device's own offset", () => {
    // Android: the logged text already has the year and zone; the result is the same.
    expect(deviceTimeText({ device: "2026-12-08T12:50:03.133-06:00", deviceText: "2026-12-08 12:50:03.133 -0600" })).toBe("2026-12-08 12:50:03.133 -0600");
    // iOS: the syslog text has no year or zone.
    expect(deviceTimeText({ device: "2026-12-08T13:16:42.542651-06:00", deviceText: "Dec 8 13:16:42.542651" })).toBe("2026-12-08 13:16:42.542651 -0600");
    expect(deviceTimeText({ device: "2026-12-08T19:16:42Z", deviceText: "x" })).toBe("2026-12-08 19:16:42 +0000");
    expect(deviceTimeText({ device: null, deviceText: "Dec 8 13:16:42.542651" })).toBe("Dec 8 13:16:42.542651");
    expect(deviceTimeText({ device: "not a time", deviceText: "as logged" })).toBe("as logged");
  });
});

describe("reviewer and file name", () => {
  test("left out without a verdict; bounded; text kept as typed, line breaks included", () => {
    expect(buildReport(input({ reviewer: { verdict: null, name: "Pat", notes: "x" } })).reviewer).toBeNull();
    const notes = "Line one\n<b>not bold</b>\n" + "x".repeat(MAX_REVIEWER_NOTES);
    const r = buildReport(input({ reviewer: { verdict: "changes_needed", name: "n".repeat(MAX_REVIEWER_NAME + 5), notes } })).reviewer;
    expect(r?.verdict).toBe("Changes needed");
    expect(r?.name).toHaveLength(MAX_REVIEWER_NAME);
    expect(r?.notes).toHaveLength(MAX_REVIEWER_NOTES);
    expect(r?.notes.startsWith("Line one\n<b>not bold</b>\n")).toBe(true);
    expect(buildReport(input({ reviewer: { verdict: "bogus" as never, name: "", notes: "" } })).reviewer).toBeNull();
  });

  test("the file name: app, run or session, date; file-safe", () => {
    expect(reportFileName(PKG, "S21 2026.6.1 featured→watch A", new Date(2026, 11, 9))).toBe("com_chickfila_play-S21_2026_6_1_featured_watch_A-qa-report-2026-12-09");
    expect(buildReport(input({ run: { id: "r", name: "Run/1", savedAt: "2026-12-08T00:00:00.000Z", isBaseline: false } })).fileName).toBe(
      "com_chickfila_play-Run_1-qa-report-2026-12-09",
    );
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("the report route", () => {
  test("#/sessions/<id>/report, with an optional sequence and comparison; bad ids are dropped", () => {
    expect(parseRoute("#/sessions/ses_1/report")).toEqual({ page: "report", sessionId: "ses_1", sequenceId: null, against: null });
    expect(parseRoute("#/sessions/ses_1/report?sequence=seq_2&against=run_3")).toEqual({ page: "report", sessionId: "ses_1", sequenceId: "seq_2", against: "run_3" });
    expect(parseRoute("#/sessions/ses_1/report?sequence=bad%20id&other=1")).toEqual({ page: "report", sessionId: "ses_1", sequenceId: null, against: null });
    expect(parseRoute("#/sessions/ses 1/report")).toEqual({ page: "live" });
    expect(parseRoute("#/sessions/ses_1")).toEqual({ page: "session", sessionId: "ses_1", eventId: null });
  });

  test("href round trips, and the nav highlights Sessions", () => {
    expect(href.report("ses_1")).toBe("#/sessions/ses_1/report");
    expect(parseRoute(href.report("ses_1", { sequence: "seq_2" }))).toEqual({ page: "report", sessionId: "ses_1", sequenceId: "seq_2", against: null });
    expect(parseRoute(href.report("ses_1", { against: "run_3" }))).toEqual({ page: "report", sessionId: "ses_1", sequenceId: null, against: "run_3" });
    expect(navSection(parseRoute(href.report("ses_1")))).toBe("sessions");
  });
});

describe("the page's helpers", () => {
  test("print waits for every part and refuses a partial report", () => {
    expect(printState([{ label: "The capture", state: "ok" }])).toEqual({ ready: true, waiting: [], errors: [] });
    expect(printState([{ label: "The capture", state: "ok" }, { label: "The comparison", state: "loading" }])).toMatchObject({ ready: false, waiting: ["The comparison"] });
    expect(printState([{ label: "Sequence “A”", state: "error", message: "agent unreachable" }])).toEqual({ ready: false, waiting: [], errors: ["Sequence “A”: agent unreachable"] });
  });

  test("the entry points are disabled while the session captures", () => {
    for (const s of ["starting", "running", "paused"]) expect(reportBlocked(s)).toBe(STOP_TO_REPORT);
    for (const s of ["stopped", "aborted", "failed"]) expect(reportBlocked(s)).toBeNull();
  });

  test("comparison choices: the app's other runs, the baseline first, then newest saved", () => {
    const r = (id: string, savedAt: string, isBaseline = false, appIdentifier = PKG) => ({ id, savedAt, isBaseline, appIdentifier });
    const runs = [r("a", "2026-12-01"), r("b", "2026-12-03"), r("base", "2026-11-01", true), r("me", "2026-12-04"), r("other", "2026-12-05", false, "com.other")];
    expect(comparisonChoices({ id: "me", appIdentifier: PKG }, runs).map((x) => x.id)).toEqual(["base", "b", "a"]);
  });

  test("at most five sequences can be ticked", () => {
    let c: string[] = [];
    for (let i = 0; i < 7; i++) c = toggleSequence(c, `s${i}`);
    expect(c).toEqual(["s0", "s1", "s2", "s3", "s4"]);
    expect(toggleSequence(c, "s2")).toEqual(["s0", "s1", "s3", "s4"]);
  });
});

describe("the reviewer preference", () => {
  const stub = () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
    return m;
  };

  test("remembered, bounded, survives an invalid value and the other preferences being saved", () => {
    const m = stub();
    expect(loadReportReviewer()).toBe("");
    m.set(PREFS_KEY, JSON.stringify({ reportReviewer: 42, theme: "dark" }));
    expect(loadReportReviewer()).toBe("");
    saveReportReviewer("x".repeat(MAX_REPORT_REVIEWER + 10));
    expect(loadReportReviewer()).toHaveLength(MAX_REPORT_REVIEWER);
    saveReportReviewer("Pat QA");
    savePrefs({ ...loadPrefs(), packageName: PKG });
    expect(loadReportReviewer()).toBe("Pat QA");
    expect(JSON.parse(m.get(PREFS_KEY)!)).toMatchObject({ packageName: PKG, reportReviewer: "Pat QA", theme: "dark" });
    expect(parseReportReviewer(["a"])).toBe("");
  });
});
