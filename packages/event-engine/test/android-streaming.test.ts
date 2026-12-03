import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  AndroidLogcatParser,
  LineSplitter,
  NormalizedEventSchema,
  ResumeDeduper,
  androidUserFromUid,
  applyUploadTypes,
  deviceTime,
  matchUploadEvent,
  normalizeAndroidEvent,
  parseBundleBody,
  parseFirebaseLogcat,
  toParameter,
  type AndroidParsedEvent,
  type ParserOutput,
} from "../src/index.ts";

const YZU = readFileSync(
  fileURLToPath(new URL("../../../fixtures/android/cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log", import.meta.url)),
  "utf8",
);
const LINES = YZU.split("\n");
const PKG = "com.chickfila.play";

/** Event identity used to compare two parses of the same input. */
const sig = (e: AndroidParsedEvent) => [e.source, e.eventName, e.appId, e.androidUser, e.timestamp, e.params.map((p) => `${p.name}=${p.raw}`)];

function runLines(lines: string[], parser = new AndroidLogcatParser(), firstId = 1) {
  const out: ParserOutput[] = [];
  lines.forEach((text, i) => out.push(...parser.push({ id: firstId + i, text }).outputs));
  return { parser, out };
}
const eventsOf = (out: ParserOutput[]) => out.flatMap((o) => (o.kind === "event" ? [o.event] : []));

describe("incremental parsing of the real capture", () => {
  test("arbitrary chunk boundaries give exactly the whole-file result", () => {
    const whole = parseFirebaseLogcat(YZU).events.map(sig);
    // Deterministic pseudo-random chunk sizes, including 1-byte chunks that split lines and multi-line chunks.
    for (const seed of [1, 7, 42, 1337]) {
      let s = seed;
      const rand = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
      const splitter = new LineSplitter();
      const parser = new AndroidLogcatParser();
      const out: ParserOutput[] = [];
      let id = 1;
      for (let i = 0; i < YZU.length; ) {
        const n = 1 + Math.floor(rand() * 400);
        for (const line of splitter.push(YZU.slice(i, i + n))) out.push(...parser.push({ id: id++, text: line }).outputs);
        i += n;
      }
      const tail = splitter.takeTail();
      if (tail !== null) out.push(...parser.push({ id: id++, text: tail }).outputs);
      out.push(...parser.flush());
      expect(eventsOf(out).map(sig)).toEqual(whole);
    }
  });

  test("CRLF input is handled", () => {
    const splitter = new LineSplitter();
    const lines = splitter.push(LINES.slice(0, 40).join("\r\n") + "\r\n");
    const { out } = runLines(lines);
    expect(eventsOf(out).map(sig)).toEqual(eventsOf(runLines(LINES.slice(0, 40)).out).map(sig));
  });

  test("events carry the Android user from the uid column; one Play Store event is from the work profile", () => {
    const events = parseFirebaseLogcat(YZU).events.filter((e) => e.source === "logging_event_line");
    expect(events.filter((e) => e.appId === PKG).every((e) => e.androidUser === 0)).toBe(true);
    const vending = events.filter((e) => e.appId === "com.android.vending").map((e) => e.androidUser);
    expect(vending.sort()).toEqual([0, 10]);
  });

  test("every CFA Play event has its context on the same thread within 3 records (high confidence)", () => {
    const events = parseFirebaseLogcat(YZU).events.filter((e) => e.appId === PKG);
    expect(events).toHaveLength(26);
    expect(events.every((e) => e.confidence === "high")).toBe(true);
    // Evidence includes the context lines, not only the event line.
    expect(events.every((e) => e.rawIds.length >= 2)).toBe(true);
    expect(events.every((e) => LINES[e.rawIds.at(-1)! - 1].includes("Logging event:"))).toBe(true);
  });

  test("events carry device time with zone", () => {
    const ev = parseFirebaseLogcat(YZU).events.find((e) => e.appId === PKG)!;
    expect(ev.deviceIso).toMatch(/^2026-12-03T\d{2}:\d{2}:\d{2}\.\d{3}-06:00$/);
    expect(ev.deviceEpochMs).toBe(Date.parse(ev.deviceIso!));
    expect(deviceTime("12-03 11:15:49.049")).toEqual({ iso: null, epochMs: null }); // -v time: no year/zone
  });

  test("the rejection links both the reason line and the rejection line", () => {
    const r = parseFirebaseLogcat(YZU).rejected[0];
    expect(r.rawIds.map((id) => LINES[id - 1].includes("Name must") || LINES[id - 1].includes("Invalid public event name"))).toEqual([true, true]);
    expect(r.androidUser).toBe(0);
  });

  test("batch dump evidence covers the event block and the app_id header", () => {
    const b = parseFirebaseLogcat(YZU).events.find((e) => e.source === "upload_batch")!;
    const text = b.rawIds.map((id) => LINES[id - 1]);
    expect(text[0]).toMatch(/: batch \{$/);
    expect(text.some((l) => l.includes("app_id: com.android.vending"))).toBe(true);
    expect(text.some((l) => l.includes("name: app_update(_au)"))).toBe(true);
  });
});

describe("logcat restarts (logcat -T <last seen time>)", () => {
  test("replaying from the last-seen millisecond drops exactly the repeats, including mid-batch", () => {
    // Cut inside the batch dump, whose ~75 lines all share one millisecond.
    const batchStart = LINES.findIndex((l) => l.endsWith(": batch {"));
    for (const cut of [batchStart + 10, batchStart + 40, 100, 300]) {
      const dedupe = new ResumeDeduper();
      const accepted: string[] = [];
      for (const l of LINES.slice(0, cut)) {
        accepted.push(l);
        dedupe.seen(l);
      }
      // What `logcat -T` prints again: a header, then every line with time >= the last seen ms.
      const from = dedupe.resumeFromEpochMs!;
      const replay = ["--------- beginning of main", ...LINES.slice(1).filter((l) => (epoch(l) ?? -1) >= from)];
      dedupe.beginReplay();
      for (const l of replay) if (!dedupe.isDuplicate(l)) accepted.push(l);
      expect(accepted).toEqual(LINES.filter((l) => l !== ""));
      // …and parsing the stitched stream gives the same events as the original.
      expect(eventsOf(runLines(accepted).out).map(sig)).toEqual(parseFirebaseLogcat(YZU).events.map(sig));
    }
  });

  test("reset() drops thread context so nothing is attributed across a gap", () => {
    const i = LINES.findIndex((l) => l.includes("Logging event:"));
    const parser = new AndroidLogcatParser();
    runLines(LINES.slice(0, i), parser);
    parser.reset();
    const ev = eventsOf(parser.push({ id: i + 1, text: LINES[i] }).outputs)[0];
    expect(ev.attribution).toBe("unknown");
    expect(ev.confidence).toBe("low");
  });

  test("flush() reports a batch dump cut off by the end of the stream", () => {
    const batchStart = LINES.findIndex((l) => l.endsWith(": batch {"));
    const { parser } = runLines(LINES.slice(0, batchStart + 20));
    const out = parser.flush();
    expect(out).toHaveLength(1);
    expect(out[0].kind === "diagnostic" && out[0].diagnostic.code).toBe("truncated_batch");
    expect(out[0].kind === "diagnostic" && out[0].diagnostic.rawIds).toHaveLength(20);
  });
});

describe("typed upgrade from upload batch dumps", () => {
  const all = parseFirebaseLogcat(YZU).events;
  const batch = all.find((e) => e.source === "upload_batch")!;

  test("the real batch event does not match any logged line (its timestamp_millis is from January)", () => {
    const candidates = all
      .filter((e) => e.source === "logging_event_line" && e.appId)
      .map((e, i) => ({ id: String(i), appId: e.appId!, eventName: e.eventName, deviceEpochMs: e.deviceEpochMs, alreadyTyped: false }));
    expect(candidates.some((c) => c.eventName === "app_update" && c.appId === "com.android.vending")).toBe(true);
    expect(matchUploadEvent(batch, candidates)).toEqual({ matched: false, reason: "no_candidate", candidateIds: [] });
  });

  test("matching requires same app, same name, nearest time within tolerance, and is never ambiguous", () => {
    const b = { appId: "a", eventName: "e", timestampMillis: 10_000 };
    const c = (id: string, ms: number | null, extra: Partial<{ appId: string; eventName: string; alreadyTyped: boolean }> = {}) => ({
      id, appId: "a", eventName: "e", deviceEpochMs: ms, alreadyTyped: false, ...extra,
    });
    expect(matchUploadEvent(b, [c("x", 10_300), c("y", 10_100)])).toMatchObject({ matched: true, candidateId: "y", deltaMs: 100 });
    expect(matchUploadEvent(b, [c("x", 9_900), c("y", 10_100)])).toMatchObject({ matched: false, reason: "ambiguous" });
    expect(matchUploadEvent(b, [c("x", 13_000)])).toMatchObject({ matched: false, reason: "no_candidate" });
    expect(matchUploadEvent(b, [c("x", 10_000, { appId: "other" }), c("y", 10_000, { eventName: "f" }), c("z", 10_000, { alreadyTyped: true }), c("w", null)])).toMatchObject({ matched: false });
  });

  test("types are applied only where the batch text equals the logged text; raw text is kept", () => {
    // Real logged params of the work-profile app_update line and the real batch params.
    const logged = all.find((e) => e.source === "logging_event_line" && e.eventName === "app_update" && e.androidUser === 10)!;
    const params = logged.params.map((p) => toParameter(p, "log_text"));
    const { parameters, warnings } = applyUploadTypes(params, batch.params);
    expect(parameters.map((p) => [p.name, p.rawValue, p.type, p.typeSource])).toEqual([
      ["previous_app_version", "54.3.07-34 [0] [PR] 1022292552", "string", "upload_batch"],
    ]);
    // The real-time line does not print ga_event_origin for this auto event; the dump does.
    expect(warnings).toEqual(['upload dump has parameter "ga_event_origin" that the real-time line did not show']);

    const changed = applyUploadTypes([{ ...params[0], rawValue: "54.3.07-34" }], batch.params);
    expect(changed.parameters[0].type).toBe("unknown");
    expect(changed.warnings[0]).toMatch(/differs from logged text/);
  });
});

describe("normalization", () => {
  test("every CFA Play event normalizes to a schema-valid canonical event with unknown types", () => {
    const events = parseFirebaseLogcat(YZU).events.filter((e) => e.appId === PKG);
    for (const [i, e] of events.entries()) {
      const n = normalizeAndroidEvent(e, {
        id: `evt_${i}`,
        sessionId: "ses_test",
        device: { id: "SERIAL", model: "SM-G991U1", osVersion: "15" },
        app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
        receivedAt: "2026-12-03T17:15:49.100Z",
        parserVersion: "test",
      });
      expect(NormalizedEventSchema.parse(n)).toEqual(n);
      expect(n.parameters.every((p) => p.type === "unknown" && p.typeSource === "log_text" && p.value === undefined)).toBe(true);
    }
  });
});

describe("helpers", () => {
  test("android user from uid", () => {
    expect(androidUserFromUid("10248")).toBe(0);
    expect(androidUserFromUid("1010248")).toBe(10);
    expect(androidUserFromUid("u0_a2")).toBe(0);
    expect(androidUserFromUid("u10_a2")).toBe(10);
    expect(androidUserFromUid("system")).toBeUndefined();
    expect(androidUserFromUid(undefined)).toBeUndefined();
  });

  test("nested-looking values stay raw with a warning (format unproven: no real items capture)", () => {
    const { params, warnings } = parseBundleBody("items=[Bundle[{item_id=1}]], value=2");
    expect(params.map((p) => [p.name, p.raw, p.type])).toEqual([["items", "[Bundle[{item_id=1}]]", "unknown"], ["value", "2", "unknown"]]);
    expect(warnings.join(" ")).toMatch(/nested/);
  });
});

function epoch(l: string) {
  const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}) ([+-]\d{4})/.exec(l);
  return m ? deviceTime(m[1], m[2]).epochMs : null;
}
