/**
 * Milestone 20: the QA pass report's model, route and helpers. Events are the
 * redacted Galaxy S21 capture, parsed by the real event-engine code; QA and
 * sequence results come from the same functions the agent uses. Events a test
 * changes are DERIVED. The "iPhone" capture is SYNTHETIC: S21 events under an
 * iOS session, with some names removed and one added.
 */
import { describe, expect, test } from "vitest";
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
  type Sequence,
  type SessionSummary,
  type StoredSequence,
} from "@nexus-mobile/event-engine/protocol";
import { buildReport, currentQa, frozenQa, MAX_APPENDIX_EVENTS } from "../src/features/report/model.ts";
import {
  addCapture,
  buildPassReport,
  captureAnchor,
  createLimiter,
  MAX_PASS_APPENDIX_EVENTS,
  MAX_PASS_CAPTURES,
  moveCapture,
  passButtonState,
  passFileName,
  passInputError,
  passName,
  sequenceCell,
  type PassCaptureInput,
  type PassInput,
} from "../src/features/report/pass.ts";
import { href, navSection, parsePassQuery, parseRoute } from "../src/app/route.ts";
import { notePassHash, passPageKey } from "../src/features/report/PassReportPage.tsx";
import { sequenceTabNote, streamTabText } from "../src/features/live/tabs.ts";
import { liveTabLabel } from "../src/features/sequences/model.ts";
import { isSessionActive, pruneSelected, toggleAllOnPage, toggleSelected } from "../src/features/sessions/history.ts";
import { PKG, realEvents } from "./helpers.ts";

// The redacted S21 fixture's serial (as in helpers.ts).
const SERIAL = "R5CR206FTHB";
// SYNTHETIC: a made-up UDID, not a real device's.
const UDID = "00008110-001A2B3C4D5E801E";
const IOS_APP = "com.tactic.cfaplaypilot";

const RULES: RuleSet = {
  ...defaultRuleSet(PKG),
  events: [
    { eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] },
    { eventName: "screen_view", parameters: [{ name: "ga_screen", type: "string" }] },
  ],
};

function session(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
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
    event_count: 0,
    rejected_count: 0,
    raw_count: 0,
    diagnostic_count: 0,
    imported_at: null,
    ...over,
  } as SessionSummary;
}

const stored = (s: Sequence, id: string): StoredSequence => ({ id, revision: 1, createdAt: "2026-12-09T10:00:00.000Z", updatedAt: "2026-12-09T10:00:00.000Z", sequence: s });

const journey = (app: string, steps: Sequence["steps"]): Sequence => ({ ...newSequence(app, "Featured → Cowz World"), strict: false, steps });
const STEPS: Sequence["steps"] = [
  { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] },
  { eventName: "element_click", conditions: [{ parameter: "name", check: "equals", value: "cowz_world" }] },
  { eventName: "cowz_world_start" },
];

function capture(id: string, events: NormalizedEvent[], over: Partial<PassCaptureInput> = {}, ses: Partial<SessionSummary> = {}): PassCaptureInput {
  const results = evaluateEvents(events, RULES);
  return {
    session: session(id, { event_count: events.length, ...ses }),
    run: null,
    events,
    qa: currentQa({ results, summary: summarize(results, events.length), ruleSetRevision: 4 }),
    sequences: [],
    comparison: null,
    appendix: false,
    ...over,
  };
}

const S21_A = realEvents("ses_a", "evt_a");
/** DERIVED: the second S21 run without its element_click. */
const S21_B = realEvents("ses_b", "evt_b").filter((e) => e.eventName !== "element_click");
/** SYNTHETIC: the "iPhone" capture: no appstate, and an event name nobody else logs. */
const IPHONE = realEvents("ses_i", "evt_i")
  .filter((e) => e.eventName !== "appstate")
  .map((e, i) => (i === 0 ? { ...e, eventName: "ios_only_event" } : e));

function runA(): PassCaptureInput {
  const c = capture("ses_a", S21_A);
  const results = evaluateEvents(S21_A, RULES);
  return { ...c, run: { id: "run_a", name: "S21 A", savedAt: "2026-12-08T12:00:00.000Z", isBaseline: true }, qa: frozenQa({ findings: results, summary: summarize(results, S21_A.length), ruleSetRevision: 3, computedAt: "2026-12-08T12:00:00.000Z" }) };
}
function runB(): PassCaptureInput {
  const c = capture("ses_b", S21_B, {}, { started_at: "2026-12-04T09:00:00.000Z", ended_at: "2026-12-04T09:06:00.000Z" });
  return { ...c, run: { id: "run_b", name: "S21 B", savedAt: "2026-12-08T12:30:00.000Z", isBaseline: false } };
}
function iphone(): PassCaptureInput {
  return capture(
    "ses_i",
    IPHONE,
    {},
    { platform: "ios", app_identifier: IOS_APP, app_version: "2027.0.0", app_version_code: null, device_model: "iPhone15,2", device_os_version: "iOS 18.1", device_id: UDID, started_at: "2026-12-02T08:00:00.000Z", ended_at: "2026-12-02T08:10:00.000Z" },
  );
}

function pass(captures: PassCaptureInput[], over: Partial<PassInput> = {}): PassInput {
  return {
    name: "",
    captures,
    redactionRules: [...ALL_REDACTION_RULES],
    reviewer: { verdict: null, name: "", notes: "" },
    agentVersion: "0.20.0",
    generatedAt: new Date(2026, 11, 10, 9, 30),
    ...over,
  };
}

describe("limits", () => {
  test("2 to 6 captures; a capture listed twice is refused", () => {
    expect(() => buildPassReport(pass([runA()]))).toThrow(/at least 2/);
    expect(() => buildPassReport(pass([runA(), runA()]))).toThrow(/listed twice/);
    const seven = Array.from({ length: 7 }, (_, i) => capture(`ses_${i}`, S21_A.slice(0, 3)));
    expect(() => buildPassReport(pass(seven))).toThrow(/at most 6/);
    expect(buildPassReport(pass(seven.slice(0, MAX_PASS_CAPTURES))).sections).toHaveLength(6);
    expect(passInputError(["a", "b"])).toBeNull();
    expect(passInputError(["a"])).toMatch(/One capture is a QA report/);
  });

  test("at most 5 sequences per capture, as M18", () => {
    const seqs = Array.from({ length: 6 }, (_, i) => {
      const s = journey(PKG, STEPS);
      return { sequence: stored({ ...s, name: `S${i}` }, `seq_${i}`), result: evaluateSequence(S21_A, s) };
    });
    const m = buildPassReport(pass([{ ...runA(), sequences: seqs }, runB()]));
    expect(m.sections[0].report.sequences).toHaveLength(5);
  });
});

describe("the summary", () => {
  test("the header: name, apps, builds and platforms, the span, generated, the disclaimer", () => {
    const m = buildPassReport(pass([runA(), runB(), iphone()]));
    expect(m.title).toBe("QA pass report");
    expect(m.name).toBe("QA pass");
    expect(m.covers).toBe(`${PKG} 2026.6.1 (422) · Android · ${IOS_APP} 2027.0.0 · iOS`);
    // The iPhone started first, S21 B ended last.
    expect(m.span.start).toMatch(/Dec 2, 2026/);
    expect(m.span.end).toMatch(/Dec 4, 2026/);
    expect(m.generated).toMatch(/^Generated .+ by Nexus Mobile 0\.20\.0$/);
    expect(m.disclaimer).toMatch(/does not show that Google Analytics received/);
    expect(m.reviewer).toBeNull();
    expect(m.columns).toEqual(["1. S21 A", "2. S21 B", expect.stringMatching(/^3\. iPhone15,2 · /)]);
  });

  test("the captures table: counts on their own, the QA source, sequences, differences only with a comparison on", () => {
    const comparison = compareRuns(
      { events: S21_A, findings: [], app: { version: "2026.6.1", versionCode: "422" } },
      { events: S21_B, findings: [], app: { version: "2026.6.1", versionCode: "422" } },
    );
    const s = journey(PKG, STEPS);
    const b = { ...runB(), comparison: { reference: { id: "run_a", name: "S21 A", isBaseline: true }, comparison }, sequences: [{ sequence: stored(s, "seq_a"), result: evaluateSequence(S21_B, s) }] };
    const m = buildPassReport(pass([runA(), b, iphone()]));
    const [a, bb, i] = m.captures;
    expect(a).toMatchObject({ label: "S21 A", device: "SM-G991U1 · Android 15", app: PKG, version: "2026.6.1 (422)", events: 26, fail: 1, warning: 2, notCheckable: 5, qaSource: "frozen, rules rev 3", sequences: "—", differences: "—", anchor: captureAnchor(0) });
    expect(bb.qaSource).toBe("current rules rev 4");
    // The reference run is capture 1 of the pass, so the cell names the capture.
    expect(bb.differences).toBe(`${comparison.differences.length} against capture 1`);
    // A reference outside the pass is named.
    const outside = buildPassReport(pass([b, iphone()])).captures[0];
    expect(outside.differences).toBe(`${comparison.differences.length} against “S21 A (baseline)”`);
    expect(bb.sequences).toMatch(/^attempts passed \d+ · failed \d+$/);
    expect(i).toMatchObject({ device: "iPhone15,2 · iOS 18.1", version: "2027.0.0", notCheckable: expect.any(Number) });
    expect(i.fail).toBe(0);
  });

  test("the reviewer block is the pass's: one verdict, bounded, never per capture", () => {
    const m = buildPassReport(pass([runA(), runB()], { reviewer: { verdict: "changes_needed", name: "QA", notes: "iOS misses appstate" } }));
    expect(m.reviewer).toEqual({ verdict: "Changes needed", name: "QA", notes: "iOS misses appstate" });
    expect(m.sections.every((s) => s.report.reviewer === null)).toBe(true);
  });
});

describe("event coverage", () => {
  test("not logged cells; a gap only where the same app logged the name elsewhere; gaps first, then differing statuses, then the rest, by name", () => {
    const m = buildPassReport(pass([runA(), runB(), iphone()]));
    const rows = m.coverage.rows;
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toEqual([...kinds].sort((x, y) => ["gap", "differs", "same"].indexOf(x) - ["gap", "differs", "same"].indexOf(y)));
    for (const k of ["gap", "differs", "same"] as const) {
      const names = rows.filter((r) => r.kind === k).map((r) => r.eventName);
      expect(names).toEqual([...names].sort());
    }
    // The iPhone app never logs appstate: not a gap, only "not logged".
    const appstate = rows.find((r) => r.eventName === "appstate")!;
    expect(appstate.kind).toBe("same");
    expect(appstate.cells.map((c) => c.text)).toEqual(["4 · fail", "4 · fail", "not logged"]);
    expect(appstate.cells.map((c) => c.gap)).toEqual([false, false, false]);
    // B (DERIVED) lacks element_click, which A, the same app, logged: a gap in B's cell only.
    const click = rows.find((r) => r.eventName === "element_click")!;
    expect(click.kind).toBe("gap");
    expect(click.cells.map((c) => c.gap)).toEqual([false, true, false]);
    expect(click.cells[1].text).toBe("not logged");
    const iosOnly = rows.find((r) => r.eventName === "ios_only_event")!;
    expect(iosOnly.cells.map((c) => c.status)).toEqual([null, null, expect.any(String)]);
    expect(iosOnly.kind).not.toBe("gap");
    expect(m.coverage.gaps).toBe(rows.filter((r) => r.kind === "gap").length);
    expect(m.coverage.differs).toBe(rows.filter((r) => r.differs).length);
    const sv = rows.find((r) => r.eventName === "screen_view")!;
    expect(sv.cells.every((c) => c.text.endsWith("· not checkable"))).toBe(true);
  });

  test("statuses that differ between captures come right after the gaps", () => {
    // DERIVED: B's appstate events all say "resumed", so B's appstate has no fail.
    const fixed = S21_A.map((e) => (e.eventName === "appstate" ? { ...e, id: `${e.id}_b`, parameters: e.parameters.map((p) => (p.name === "state" ? { ...p, rawValue: "resumed" } : p)) } : { ...e, id: `${e.id}_b` }));
    const m = buildPassReport(pass([runA(), capture("ses_b", fixed)]));
    const first = m.coverage.rows[0];
    expect(m.coverage.gaps).toBe(0);
    expect(first).toMatchObject({ eventName: "appstate", kind: "differs" });
    expect(first.cells[0].status).toBe("fail");
    expect(first.cells[1].status).not.toBe("fail");
  });

  test("a differing status is counted on a gap row too", () => {
    // DERIVED: B's appstate events all say "resumed" (no fail), and B lacks element_click.
    const b = runB().events.map((e) => (e.eventName === "appstate" ? { ...e, parameters: e.parameters.map((p) => (p.name === "state" ? { ...p, rawValue: "resumed" } : p)) } : e));
    const c = runA().events.filter((e) => e.eventName !== "appstate").map((e) => ({ ...e, id: `${e.id}_c` }));
    const m = buildPassReport(pass([runA(), capture("ses_b2", b), capture("ses_c", c)]));
    const appstate = m.coverage.rows.find((r) => r.eventName === "appstate")!;
    expect(appstate).toMatchObject({ kind: "gap", differs: true });
    expect(m.coverage.differs).toBeGreaterThanOrEqual(1);
  });

  test("the cross-app note only when the app identifiers differ", () => {
    expect(buildPassReport(pass([runA(), runB()])).coverage.crossAppNote).toBeNull();
    expect(buildPassReport(pass([runA(), iphone()])).coverage.crossAppNote).toMatch(/more than one app/);
  });
});

describe("recurring findings", () => {
  test("grouped by event, path and message; only those in 2 or more captures; the rest counted", () => {
    const m = buildPassReport(pass([runA(), runB(), iphone()]));
    const r = m.recurring;
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows.every((x) => x.captures >= 2)).toBe(true);
    const fail = r.rows.find((x) => x.eventName === "appstate" && x.status === "fail")!;
    // In A and B, never on the iPhone (no appstate there).
    expect(fail).toMatchObject({ captures: 2, events: 2, statusLabel: "fail", text: "parameter state: logged text is not one of the 2 allowed values (exact, case-sensitive)" });
    const sv = r.rows.find((x) => x.eventName === "screen_view")!;
    expect(sv.captures).toBe(3);
    // The status order: fail first.
    expect(r.rows[0].status).toBe("fail");
  });

  test("findings in one capture only are counted, not listed", () => {
    // DERIVED: only A has the appstate failure.
    const clean = S21_A.filter((e) => e.eventName !== "appstate").map((e) => ({ ...e, id: `${e.id}_c` }));
    const m = buildPassReport(pass([runA(), capture("ses_c", clean)]));
    expect(m.recurring.rows.some((x) => x.eventName === "appstate")).toBe(false);
    expect(m.recurring.singleCapture).toBeGreaterThanOrEqual(2);
    expect(m.recurring.text).toMatch(/^\d+ other findings occur in one capture only: see that capture's section\.$/);
  });
});

describe("sequences across captures", () => {
  test("matched by name; not tested where a capture has none of that name; left out below two", () => {
    const android = journey(PKG, STEPS);
    const ios = journey(IOS_APP, STEPS);
    const a = { ...runA(), sequences: [{ sequence: stored(android, "seq_android"), result: evaluateSequence(S21_A, android) }] };
    // On the iPhone the journey fails: element_click is logged, then removed (DERIVED), so step 2 is missing.
    const iEvents = IPHONE.filter((e) => e.eventName !== "element_click");
    const i = { ...capture("ses_i", iEvents, {}, { platform: "ios", app_identifier: IOS_APP, device_id: UDID, device_model: "iPhone15,2" }), sequences: [{ sequence: stored(ios, "seq_ios"), result: evaluateSequence(iEvents, ios) }] };
    const m = buildPassReport(pass([a, runB(), i]));
    expect(m.sequencesAcross?.note).toMatch(/matched by name/);
    expect(m.sequencesAcross?.rows).toEqual([
      { name: "Featured → Cowz World", cells: [expect.objectContaining({ text: "passed", tone: "ok" }), { text: "not tested", tone: "neutral" }, { text: "failed (step 2 missing)", tone: "error" }] },
    ]);
    expect(buildPassReport(pass([a, runB()])).sequencesAcross).toBeNull();
  });

  test("the cell text: passed, failed with the first problem, no attempt", () => {
    const step = (status: "matched" | "missing" | "out_of_order") => ({ label: "x", status, statusLabel: status, time: null, nearMisses: null });
    const block = (attempts: Array<{ status: "passed" | "failed"; steps: ReturnType<typeof step>[] }>) => ({
      id: "s",
      name: "J",
      mode: "order only",
      steps: [],
      summary: "",
      attempts: attempts.map((a, k) => ({ index: k + 1, statusLabel: a.status, findings: [], ...a })),
      noAttempt: null,
      noAttemptMisses: [],
    });
    expect(sequenceCell(block([]))).toEqual({ text: "no attempt", tone: "error" });
    expect(sequenceCell(block([{ status: "passed", steps: [step("matched")] }, { status: "passed", steps: [step("matched")] }])).text).toBe("passed ×2");
    expect(sequenceCell(block([{ status: "failed", steps: [step("matched"), step("matched"), step("missing")] }])).text).toBe("failed (step 3 missing)");
    expect(sequenceCell(block([{ status: "passed", steps: [step("matched")] }, { status: "failed", steps: [step("out_of_order")] }])).text).toBe("1 passed · failed (step 1 out of order)");
  });
});

describe("each capture's section", () => {
  test("equals buildReport for that capture alone, with the same options (not redacted)", () => {
    const s = journey(PKG, STEPS);
    const a = { ...runA(), appendix: true, sequences: [{ sequence: stored(s, "seq_a"), result: evaluateSequence(S21_A, s) }] };
    const b = runB();
    const m = buildPassReport(pass([a, b], { redactionRules: [] }));
    const opts = { redactionRules: [], reviewer: { verdict: null, name: "", notes: "" }, agentVersion: "0.20.0", generatedAt: new Date(2026, 11, 10, 9, 30) };
    expect(m.sections[0].report).toEqual(buildReport({ ...a, ...opts }));
    expect(m.sections[1].report).toEqual(buildReport({ ...b, ...opts }));
  });

  test("redacted, the first capture's section equals its own report but for the pass-wide counts", () => {
    const a = { ...runA(), appendix: true };
    const m = buildPassReport(pass([a, runB()]));
    const alone = buildReport({ ...a, redactionRules: [...ALL_REDACTION_RULES], reviewer: { verdict: null, name: "", notes: "" }, agentVersion: "0.20.0", generatedAt: new Date(2026, 11, 10, 9, 30) });
    expect({ ...m.sections[0].report, redaction: null }).toEqual({ ...alone, redaction: null });
  });
});

describe("redaction", () => {
  test("one redactor across captures: the same serial gets the same replacement in two headers", () => {
    const m = buildPassReport(pass([runA(), runB(), iphone()]));
    const id = (i: number) => m.sections[i].report.facts.find((f) => f.label === "Device id")?.value;
    expect(id(0)).toBe("REDACTED-DEVICE-1");
    expect(id(1)).toBe("REDACTED-DEVICE-1");
    expect(id(2)).toBe("REDACTED-DEVICE-2");
    expect(JSON.stringify(m)).not.toContain(SERIAL);
    expect(JSON.stringify(m)).not.toContain(UDID);
  });

  test("a serial logged in another capture's values is replaced too (DERIVED)", () => {
    const events = S21_A.map((e, i) => (i === 2 ? { ...e, parameters: [...e.parameters, { name: "debug_ids", rawValue: `seen ${UDID}`, type: "unknown" as const, typeSource: "log_text" as const }] } : e));
    const m = buildPassReport(pass([{ ...runA(), events, appendix: true }, iphone()]));
    expect(m.sections[0].report.appendix?.events[2].parameters.at(-1)?.rawValue).toBe("seen REDACTED-DEVICE-2");
  });

  test("the summary shows no serial; one footer for the pass; stored data unchanged", () => {
    const caps = [runA(), runB(), iphone()];
    const before = JSON.stringify(caps);
    const m = buildPassReport(pass(caps));
    const summary = JSON.stringify({ ...m, sections: null, redaction: null });
    expect(summary).not.toContain("REDACTED-DEVICE");
    expect(summary).not.toContain(SERIAL);
    expect(m.redaction.text).toMatch(/^Redacted: gmp_app_id, uuid, ga_session_id, instance_ids, device_serial, user_id · \d+ replacements across 3 captures$/);
    expect(m.redaction.byRule.device_serial).toBe(3);
    expect(JSON.stringify(caps)).toBe(before);
    // Off: serials as logged in the sections, never in the summary.
    const off = buildPassReport(pass(caps, { redactionRules: [] }));
    expect(off.redaction).toMatchObject({ on: false, text: "Not redacted: contains identifiers as logged" });
    expect(JSON.stringify({ ...off, sections: null })).not.toContain(SERIAL);
    expect(off.sections[0].report.facts.find((f) => f.label === "Device id")?.value).toBe(SERIAL);
  });
});

describe("appendix caps", () => {
  /** SYNTHETIC: copies of the capture's events, to reach the caps. */
  const many = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => ({ ...S21_A[i % S21_A.length], id: `${prefix}_${i}`, sessionId: prefix }));

  test("2,000 per capture and 6,000 in total, with notes that name the capture", () => {
    const caps = Array.from({ length: 4 }, (_, k) => ({ ...capture(`ses_${k}`, many(`syn${k}`, 2500)), run: { id: `r${k}`, name: `Run ${k}`, savedAt: "2026-12-08T12:00:00.000Z", isBaseline: false }, appendix: true }));
    const m = buildPassReport(pass(caps, { redactionRules: [] }));
    const shown = m.sections.map((s) => s.report.appendix?.events.length);
    expect(shown).toEqual([MAX_APPENDIX_EVENTS, MAX_APPENDIX_EVENTS, MAX_APPENDIX_EVENTS, 0]);
    expect(shown.reduce((a, b) => a! + b!, 0)).toBe(MAX_PASS_APPENDIX_EVENTS);
    expect(m.sections[0].report.appendix?.note).toBe("The appendix of “Run 0” is limited to the first 2,000 of 2,500 events. Use Export CSV for all of them.");
    expect(m.sections[3].report.appendix?.note).toBe("The appendix of “Run 3” is left out: a pass report lists at most 6,000 events in all. Use Export CSV for all of them.");
  });

  test("a capture cut by the pass's total says so", () => {
    const caps = [
      { ...capture("ses_0", many("a", 2000)), appendix: true },
      { ...capture("ses_1", many("b", 2000)), appendix: true },
      { ...capture("ses_2", many("c", 1500)), appendix: true },
      { ...capture("ses_3", many("d", 1000)), run: { id: "r3", name: "Last", savedAt: "2026-12-08T12:00:00.000Z", isBaseline: false }, appendix: true },
    ];
    const m = buildPassReport(pass(caps, { redactionRules: [] }));
    expect(m.sections.map((s) => s.report.appendix?.events.length)).toEqual([2000, 2000, 1500, 500]);
    expect(m.sections[2].report.appendix?.note).toBeNull();
    expect(m.sections[3].report.appendix?.note).toBe("The appendix of “Last” is limited to the first 500 of 1,000 events. A pass report lists at most 6,000 events in all. Use Export CSV for all of them.");
  });
});

describe("words and the file name", () => {
  test("no pass rate, Ready or Launch anywhere; QA pass is the pass's name", () => {
    const s = journey(PKG, STEPS);
    const m = buildPassReport(
      pass([{ ...runA(), appendix: true, sequences: [{ sequence: stored(s, "seq_a"), result: evaluateSequence(S21_A, s) }] }, runB(), iphone()], {
        reviewer: { verdict: "approved", name: "QA", notes: "" },
      }),
    );
    const all = JSON.stringify(m);
    for (const word of [/pass rate/i, /\bReady\b/, /Launch/i, /%/]) expect(all).not.toMatch(word);
    expect(all).toContain("QA pass");
  });

  test("the name: trimmed, bounded, QA pass when empty; the file name is file-safe", () => {
    expect(passName("  ")).toBe("QA pass");
    expect(passName("x".repeat(200))).toHaveLength(120);
    const at = new Date(2026, 11, 10, 9, 30);
    expect(passFileName("", at)).toBe("qa-pass-2026-12-10");
    expect(passFileName("Release 2026.6 / iOS + Android", at)).toBe("release-2026_6-_-ios-_-android-2026-12-10");
    expect(buildPassReport(pass([runA(), runB()], { name: " Sprint 42 " })).fileName).toBe("sprint-42-2026-12-10");
  });
});

describe("the route", () => {
  test("order kept, duplicates and invalid ids dropped, the cap at 6, with a notice", () => {
    const r = parseRoute("#/reports/pass?s=b,a,b,c,d,e,f,g,../x");
    expect(r).toMatchObject({ page: "pass-report", sessionIds: ["b", "a", "c", "d", "e", "f"], name: null, sequenceIds: [] });
    expect(r.page === "pass-report" && r.notice).toBe("Left out of the link's captures: 1 duplicate, 1 invalid id, 1 beyond the limit of 6.");
    expect(parsePassQuery("s=a,b").notice).toBeNull();
  });

  test("name, repeated sequence, and fewer than 2 ids", () => {
    const r = parsePassQuery("s=a&name=Sprint%2042&sequence=seq_1&sequence=seq_2&sequence=seq_1&sequence=%3Cx%3E");
    expect(r).toMatchObject({ sessionIds: ["a"], name: "Sprint 42", sequenceIds: ["seq_1", "seq_2"] });
    expect(parsePassQuery("").sessionIds).toEqual([]);
    expect(parsePassQuery(`s=a,b&name=${"n".repeat(300)}`).name).toHaveLength(120);
  });

  test("href round trips, and the nav highlights Sessions", () => {
    const h = href.passReport(["ses_b", "ses_a"], { name: "Sprint 42 & co", sequences: ["seq_1", "seq_2"] });
    expect(h).toBe("#/reports/pass?s=ses_b,ses_a&name=Sprint+42+%26+co&sequence=seq_1&sequence=seq_2");
    const r = parseRoute(h);
    expect(r).toMatchObject({ page: "pass-report", sessionIds: ["ses_b", "ses_a"], name: "Sprint 42 & co", sequenceIds: ["seq_1", "seq_2"], notice: null });
    expect(navSection(r)).toBe("sessions");
    expect(href.passReport(["ses_a"])).toBe("#/reports/pass?s=ses_a");
  });
});

describe("the page's helpers", () => {
  test("the page keeps its key for links it wrote itself, and remounts for any other pass link", () => {
    const first = href.passReport(["ses_a", "ses_b"], {});
    expect(passPageKey(first)).toBe(first);
    // The page removes a capture and writes the new selection into the URL: same page, same state.
    const own = href.passReport(["ses_b"], {});
    notePassHash(own);
    expect(passPageKey(own)).toBe(first);
    // A pasted or followed link to another pass is a new pass.
    const other = href.passReport(["ses_c", "ses_d"], {});
    expect(passPageKey(other)).toBe(other);
  });

  test("Pass report… is disabled below 2 and above 6, and says why", () => {
    expect(passButtonState(0)).toMatchObject({ disabled: true, title: "Check at least 2 captures to make a pass report" });
    expect(passButtonState(1).disabled).toBe(true);
    expect(passButtonState(2).disabled).toBe(false);
    expect(passButtonState(6).disabled).toBe(false);
    expect(passButtonState(7)).toMatchObject({ disabled: true, title: "A pass report holds at most 6 captures: 7 are checked" });
  });

  test("Sessions: the checked order is the pass's order, and a running capture cannot be checked", () => {
    const list = [session("ses_1"), session("ses_2", { status: "running", ended_at: null }), session("ses_3")];
    let sel = toggleSelected(new Set(), "ses_3");
    sel = toggleSelected(sel, "ses_1");
    expect([...sel]).toEqual(["ses_3", "ses_1"]);
    expect(isSessionActive(list[1], null)).toBe(true);
    expect([...toggleAllOnPage(new Set(), list, null)]).toEqual(["ses_1", "ses_3"]);
    // A session that started capturing drops out of the selection.
    expect([...pruneSelected(new Set(["ses_2", "ses_3"]), list, null)]).toEqual(["ses_3"]);
    expect(href.passReport([...sel])).toBe("#/reports/pass?s=ses_3,ses_1");
  });

  test("reorder, add and remove captures", () => {
    expect(moveCapture(["a", "b", "c"], 1, -1)).toEqual(["b", "a", "c"]);
    expect(moveCapture(["a", "b", "c"], 2, 1)).toEqual(["a", "b", "c"]);
    expect(addCapture(["a"], "a")).toEqual(["a"]);
    expect(addCapture(["a", "b", "c", "d", "e", "f"], "g")).toHaveLength(6);
    expect(addCapture(["a"], "b")).toEqual(["a", "b"]);
  });

  test("the limiter runs at most 2 reads at a time, in order", async () => {
    const limit = createLimiter(2);
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    const task = (i: number) => () =>
      new Promise<number>((resolve) => {
        running++;
        peak = Math.max(peak, running);
        order.push(i);
        setTimeout(() => {
          running--;
          resolve(i);
        }, 5);
      });
    const failing = limit(() => Promise.reject(new Error("agent stopped")));
    const all = Promise.all([1, 2, 3, 4, 5, 6].map((i) => limit(task(i))));
    await expect(failing).rejects.toThrow("agent stopped");
    expect(await all).toEqual([1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("the Live tab label (section 0)", () => {
  test("short visible text; the full text in the accessible name and the title", () => {
    const note = sequenceTabNote({ text: "6/7", tone: null });
    expect(note).toBe("steps done in the latest attempt");
    const t = streamTabText("Sequence", "6/7", note);
    expect(t.visible).toBe("Sequence 6/7");
    expect(t.accessible).toBe("Sequence 6/7 (steps done in the latest attempt)");
    expect(t.title).toBe("Sequence 6/7: steps done in the latest attempt");
    expect(sequenceTabNote({ text: "2/7", tone: "error" })).toBe("the latest attempt has a finding");
    expect(sequenceTabNote(liveTabLabel(null, 3))).toBeUndefined();
    expect(streamTabText("Stream", 12)).toEqual({ visible: "Stream 12", accessible: "Stream 12", title: "Stream 12" });
  });
});
