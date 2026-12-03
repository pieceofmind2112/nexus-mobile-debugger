/**
 * iOS parser 1.0.0: regression on the three real (redacted) fixtures, and the
 * incremental contract: chunked input must give exactly the one-pass result.
 */
import { describe, test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  inferSyslogTime,
  IosSyslogParser,
  LineSplitter,
  normalizeIosEvent,
  NormalizedEventSchema,
  parseFirebaseSyslog,
  type IosParserOutput,
} from "../src/index.ts";

const fx = (name: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/ios/${name}`, import.meta.url)), "utf8");
const FIXTURES = {
  full: fx("cfa-play-testflight-build423_firebase_idevicesyslog.log"),
  filtered: fx("cfa-play-testflight-build423_idevicesyslog-m-FirebaseAnalytics.log"),
  disabled: fx("cfa-play-testflight-build423_debug-disabled-then-plain-launch.log"),
};

/** Deterministic PRNG so a failure is reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** Feeds `text` through LineSplitter in random chunks, like a live stdout pipe. */
function parseChunked(text: string, seed: number, maxChunk: number) {
  const rand = rng(seed);
  const parser = new IosSyslogParser();
  const splitter = new LineSplitter();
  const outputs: IosParserOutput[] = [];
  let id = 0;
  for (let i = 0; i < text.length; ) {
    const n = 1 + Math.floor(rand() * maxChunk);
    for (const line of splitter.push(text.slice(i, i + n))) outputs.push(...parser.push({ id: ++id, text: line }).outputs);
    i += n;
  }
  const tail = splitter.takeTail();
  if (tail !== null) outputs.push(...parser.push({ id: ++id, text: tail }).outputs);
  outputs.push(...parser.flush());
  return { outputs, processes: parser.processStates() };
}

function parseOnePass(text: string) {
  const parser = new IosSyslogParser();
  const outputs: IosParserOutput[] = [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  lines.forEach((t, i) => outputs.push(...parser.push({ id: i + 1, text: t }).outputs));
  outputs.push(...parser.flush());
  return { outputs, processes: parser.processStates() };
}

describe("regression on the real fixtures", () => {
  test("full idevicesyslog capture: 16 events, all linked to their Event logged record, debug mode on", () => {
    const r = parseFirebaseSyslog(FIXTURES.full);
    assert.equal(r.events.length, 16);
    assert.deepEqual(r.diagnostics, []);
    assert.ok(r.events.every((e) => e.loggedParams && e.debugMode && e.confidence === "high" && e.pid === 38763));
    assert.deepEqual(r.processes.map((p) => [p.pid, p.debugModeMarked]), [[38763, true]]);
  });

  test("-m FirebaseAnalytics capture: 47 events, 1 rejection, per-launch debug logging on", () => {
    const r = parseFirebaseSyslog(FIXTURES.filtered);
    assert.equal(r.events.length, 47);
    assert.equal(r.events.filter((e) => e.loggedParams && e.debugMode).length, 47);
    assert.deepEqual(r.rejected.map((x) => [x.pid, x.eventName]), [[1005, "age-requested"]]);
    assert.deepEqual(r.diagnostics, []);
    const p = r.processes.find((x) => x.pid === 1005)!;
    assert.equal(p.started, true);
    assert.equal(p.debugLogging, true);
    assert.equal(p.hintArgument, "-noFIRAnalyticsDebugEnabled");
    // Names exactly as logged, short names split off.
    const sv = r.events.find((e) => e.eventName === "screen_view")!;
    assert.equal(sv.shortName, "_vs");
    assert.equal(r.events.find((e) => e.eventName === "error")!.shortName, "_err");
  });

  test("-FIRDebugDisabled launch then plain launch: no events from the disabled pid, debug back on for the next", () => {
    const r = parseFirebaseSyslog(FIXTURES.disabled);
    assert.deepEqual([...new Set(r.events.map((e) => e.pid))], [992]);
    assert.deepEqual(r.events.map((e) => e.eventName), ["startup", "screen_view", "activity_start", "error"]);
    // Rejections are printed at Error level even without debug logging.
    assert.deepEqual(r.rejected.map((x) => [x.pid, x.eventName]), [[986, "age-requested"], [992, "age-requested"]]);
    const off = r.processes.find((p) => p.pid === 986)!;
    const on = r.processes.find((p) => p.pid === 992)!;
    assert.equal(off.debugLogging, false);
    assert.equal(off.hintArgument, "-FIRAnalyticsDebugEnabled");
    assert.equal(off.debugModeMarked, undefined);
    assert.equal(on.debugLogging, true);
    assert.equal(on.debugModeMarked, true);
  });

  test("Event logged adds only _dbg and _r; logged params are the app's", () => {
    const e = parseFirebaseSyslog(FIXTURES.disabled).events[0];
    assert.deepEqual(e.params.map((p) => p.name), ["build", "ga_event_origin", "userDeviceCategory"]);
    assert.deepEqual(e.loggedParams!.map((p) => p.shortName).filter(Boolean), ["_dbg", "_o", "_r"]);
    assert.equal(e.rawIds.length, 5); // header + 3 params + "}"
    assert.equal(e.debugRawIds.length, 7);
    assert.equal(e.loggedRawIds.length, 7);
  });

  test("user_id values are already redacted in the committed fixtures", () => {
    const ids = parseFirebaseSyslog(FIXTURES.filtered).events.flatMap((e) => e.params.filter((p) => p.name === "user_id").map((p) => p.raw));
    assert.ok(ids.length > 0);
    assert.ok(ids.every((v) => /^00000000-0000-4000-8000-\d{12}$/.test(v)));
  });
});

describe("incremental parsing", () => {
  for (const [name, text] of Object.entries(FIXTURES)) {
    test(`${name}: random chunks give the same result as one pass`, () => {
      const one = parseOnePass(text);
      for (const [seed, max] of [[1, 7], [2, 64], [3, 333], [4, 4096], [5, 1]] as const) {
        const chunked = parseChunked(text, seed, max);
        assert.deepEqual(chunked.outputs, one.outputs, `seed ${seed}, max chunk ${max}`);
        assert.deepEqual(chunked.processes, one.processes);
      }
    });
  }

  test("CRLF line endings parse the same", () => {
    const one = parseOnePass(FIXTURES.disabled);
    const crlf = parseChunked(FIXTURES.disabled.replace(/\n/g, "\r\n"), 9, 50);
    assert.deepEqual(crlf.outputs, one.outputs);
  });
});

const H = (pid: number, code: string, msg: string, level = "Debug") =>
  `Dec  3 12:21:41.080855 CFAPlay(UnityFramework)[${pid}] <${level}>: 12.12.0 - [FirebaseAnalytics][${code}] ${msg}`;

describe("streaming edge cases", () => {
  test("a record cut off by a collector restart is emitted truncated, and continuation lines after it are orphans", () => {
    const p = new IosSyslogParser();
    p.push({ id: 1, text: H(7, "I-ACS023051", "Logging event: origin, name, params: app, x, {") });
    p.push({ id: 2, text: "    a = 1;" });
    const out = p.reset();
    const ev = out.find((o) => o.kind === "event");
    assert.ok(ev && ev.kind === "event");
    assert.equal(ev.event.params.length, 1);
    assert.equal(ev.event.confidence, "low");
    assert.match(ev.event.warnings[0], /not closed/);
    const after = p.push({ id: 3, text: "    b = 2;" });
    assert.equal(after.status, "orphan");
    assert.equal(after.outputs[0].kind === "diagnostic" && after.outputs[0].diagnostic.code, "orphan_line");
  });

  test("the next header closes an unterminated record", () => {
    const p = new IosSyslogParser();
    p.push({ id: 1, text: H(7, "I-ACS023051", "Logging event: origin, name, params: app, x, {") });
    p.push({ id: 2, text: "    a = 1;" });
    p.push({ id: 3, text: H(7, "I-ACS023051", "Logging event: origin, name, params: app, y, {") });
    // x is held until y's record is complete (the same pid started its next event).
    const r = p.push({ id: 4, text: "}" });
    const ev = r.outputs.find((o) => o.kind === "event");
    assert.ok(ev && ev.kind === "event" && ev.event.eventName === "x" && ev.event.confidence === "low");
  });

  test("a malformed parameter line becomes a warning, never a value", () => {
    const p = new IosSyslogParser();
    p.push({ id: 1, text: H(7, "I-ACS023051", "Logging event: origin, name, params: app, x, {") });
    p.push({ id: 2, text: "    good = yes;" });
    p.push({ id: 3, text: "    broken line without equals" });
    p.push({ id: 4, text: "}" });
    const ev = p.flush().find((o) => o.kind === "event");
    assert.ok(ev && ev.kind === "event");
    assert.deepEqual(ev.event.params.map((x) => x.raw), ["yes"]);
    assert.equal(ev.event.confidence, "medium");
    assert.match(ev.event.warnings[0], /unparseable parameter line/);
  });

  test("another subsystem's message ends an open record instead of being swallowed", () => {
    const p = new IosSyslogParser();
    p.push({ id: 1, text: H(7, "I-ACS023051", "Logging event: origin, name, params: app, x, {") });
    const r = p.push({ id: 2, text: "Dec  3 12:21:41.090000 SpringBoard[55] <Notice>: something about FirebaseAnalytics" });
    assert.equal(r.status, "other_message");
    const ev = p.flush().find((o) => o.kind === "event");
    assert.ok(ev && ev.kind === "event" && ev.event.warnings.some((w) => /not closed/.test(w)));
  });

  test("words like 'event' in an unknown record never make an event", () => {
    const p = new IosSyslogParser();
    const r = p.push({ id: 1, text: H(7, "I-ACS023999", "Logging event later, maybe") });
    assert.equal(r.status, "firebase_other");
    assert.deepEqual(p.flush(), []);
  });

  test("an Event logged record with no matching Logging event is a diagnostic", () => {
    const p = new IosSyslogParser();
    p.push({ id: 1, text: H(7, "I-ACS023072", "Event logged. Event name, event params: y, {") });
    const r = p.push({ id: 2, text: "}" });
    assert.equal(r.outputs[0].kind === "diagnostic" && r.outputs[0].diagnostic.code, "unlinked_event_logged");
  });

  test("events from two pids interleaved stay separate", () => {
    const p = new IosSyslogParser();
    const outs: IosParserOutput[] = [];
    const feed = (t: string) => outs.push(...p.push({ id: outs.length + 100 + Math.random(), text: t }).outputs);
    feed(H(1, "I-ACS023051", "Logging event: origin, name, params: app, a, {"));
    feed("}");
    feed(H(2, "I-ACS023051", "Logging event: origin, name, params: app, b, {"));
    feed("}");
    feed(H(1, "I-ACS023072", "Event logged. Event name, event params: a, {"));
    feed("}");
    feed(H(2, "I-ACS023072", "Event logged. Event name, event params: b, {"));
    feed("}");
    const evs = outs.flatMap((o) => (o.kind === "event" ? [o.event] : []));
    assert.deepEqual(evs.map((e) => [e.pid, e.eventName, !!e.loggedParams]), [[1, "a", true], [2, "b", true]]);
  });

  test("an unrecognised I-ACS013002 message is a diagnostic, not a guessed rejection", () => {
    const p = new IosSyslogParser();
    const r = p.push({ id: 1, text: H(7, "I-ACS013002", "Something else entirely", "Error") });
    assert.equal(r.outputs[0].kind === "diagnostic" && r.outputs[0].diagnostic.code, "unrecognised_rejection");
  });
});

describe("time inference and normalization", () => {
  const clock = { referenceEpochMs: Date.parse("2026-12-03T12:00:00-06:00"), utcOffsetMinutes: -360, source: "device_clock" as const };

  test("year and zone come from the reference clock", () => {
    const t = inferSyslogTime("Dec  3 11:26:19.021656", clock);
    assert.equal(t.iso, "2026-12-03T11:26:19.021-06:00");
    assert.equal(t.epochMs, Date.parse("2026-12-03T11:26:19.021-06:00"));
  });

  test("New Year rollover picks the nearest year", () => {
    const nye = { ...clock, referenceEpochMs: Date.parse("2027-01-01T00:00:05-06:00") };
    assert.equal(inferSyslogTime("Dec 31 23:59:59.500000", nye).iso, "2026-12-31T23:59:59.500-06:00");
    assert.equal(inferSyslogTime("Jan  1 00:00:01.000000", nye).iso, "2027-01-01T00:00:01.000-06:00");
  });

  test("unparseable time gives null, not a guess", () => {
    assert.deepEqual(inferSyslogTime("yesterday", clock), { iso: null, epochMs: null });
  });

  test("normalized event validates, keeps raw text, marks inferred time, types unknown", () => {
    const e = parseFirebaseSyslog(FIXTURES.full).events.find((x) => x.eventName === "cowz_world_start")!;
    const ev = normalizeIosEvent(e, {
      id: "evt_1", sessionId: "ses_1", device: { id: "00008140-000000000000001C", model: "iPhone17,1", osVersion: "iOS 27.2.1" },
      app: { packageName: "com.tactic.cfaplaypilot", versionName: "2027.0.0", versionCode: "423" }, receivedAt: "2026-12-03T17:26:19.100Z",
      parserVersion: "1.0.0", clock, attribution: "pid_process_list", resolved: { bundleId: "com.tactic.cfaplaypilot", executable: "/x/CFAPlay.app/CFAPlay" }, rawIds: e.rawIds,
    });
    NormalizedEventSchema.parse(ev);
    assert.equal(ev.platform, "ios");
    assert.equal(ev.app.packageName, "com.tactic.cfaplaypilot");
    assert.equal(ev.timestamps.deviceText, e.timestamp);
    assert.deepEqual(ev.timestamps.deviceTimeInferred, { year: true, zone: true, source: "device_clock", utcOffsetMinutes: -360 });
    assert.ok(ev.parameters.every((p) => p.type === "unknown" && p.value === undefined && p.typeSource === "log_text"));
    assert.equal(ev.parameters.find((p) => p.name === "first_time_user")!.rawValue, "False");
    assert.equal(ev.capture.ios!.debugMarked, true);
    assert.ok(ev.capture.ios!.sdkLoggedParameters!.some((p) => p.shortName === "_dbg"));
    assert.deepEqual(ev.warnings, []);
    assert.equal(ev.capture.confidence, "high");
  });

  test("ambiguous attribution lowers confidence and says why", () => {
    const e = parseFirebaseSyslog(FIXTURES.full).events[0];
    const ev = normalizeIosEvent(e, {
      id: "evt_2", sessionId: "ses_1", device: { id: "u" }, app: { packageName: "com.tactic.cfaplaypilot" }, receivedAt: "2026-12-03T17:26:19.100Z",
      parserVersion: "1.0.0", clock, attribution: "ambiguous", warnings: ["attribution ambiguous"], rawIds: e.rawIds,
    });
    assert.equal(ev.capture.confidence, "medium");
    assert.deepEqual(ev.warnings, ["attribution ambiguous"]);
    assert.equal(ev.capture.ios!.resolvedBundleId, undefined);
  });
});
