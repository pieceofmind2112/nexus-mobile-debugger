import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseBundleBody, parseFirebaseLogcat, parseLogcatLine } from "./parse-firebase-logcat.ts";

const fixture = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/android/${name}`, import.meta.url)), "utf8");

const YZU = fixture("cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log");
const TIME = fixture("cfa-play-2026.6.1_fa_time.log");
const PKG = "com.chickfila.play";

test("every line of the real capture is recognised", () => {
  for (const text of [YZU, TIME]) {
    const r = parseFirebaseLogcat(text);
    assert.equal(r.stats.unrecognisedLines, 0);
    assert.deepEqual(r.diagnostics, []);
  }
});

test("attributes service-side events to the right package", () => {
  const r = parseFirebaseLogcat(YZU);
  const lines = r.events.filter((e) => e.source === "logging_event_line");
  assert.equal(lines.length, 28);
  assert.equal(lines.filter((e) => e.appId === PKG).length, 26);
  assert.equal(lines.filter((e) => e.appId === "com.android.vending").length, 2);
  assert.ok(lines.every((e) => e.attribution === "service_context"));
});

test("-v time (documented format) and -v threadtime,year,zone,uid give the same events", () => {
  const a = parseFirebaseLogcat(YZU).events.map((e) => [e.eventName, e.appId, e.params.map((p) => p.raw)]);
  const b = parseFirebaseLogcat(TIME).events.map((e) => [e.eventName, e.appId, e.params.map((p) => p.raw)]);
  assert.deepEqual(a, b);
});

test("parses a custom event exactly as logged, without coercing values", () => {
  const ev = parseFirebaseLogcat(YZU).events.find((e) => e.eventName === "cowz_world_activity_complete")!;
  assert.equal(ev.origin, "app");
  const p = Object.fromEntries(ev.params.map((x) => [x.name, x]));
  assert.equal(p.activity_name.raw, "Maze Racing");
  assert.equal(p.golden_acorns_found.raw, "True"); // C#-style bool text from Unity, kept verbatim
  assert.equal(p.time.raw, "0");
  assert.equal(p.timestamp.raw, "1/1/0001 12:00:00 AM +00:00");
  assert.equal(p.ga_screen.shortName, "_sn");
  assert.ok(ev.params.every((x) => x.type === "unknown"), "Bundle text does not carry types");
  assert.equal(ev.params.length, 15);
});

test("keeps empty-string parameter values", () => {
  const ev = parseFirebaseLogcat(YZU).events.find((e) => e.eventName === "activity_start")!;
  const component = ev.params.find((p) => p.name === "component")!;
  assert.equal(component.raw, "");
});

test("splits reserved names into display name and short name", () => {
  const ev = parseFirebaseLogcat(YZU).events.find((e) => e.eventName === "screen_view" && e.origin === "app")!;
  assert.equal(ev.shortName, "_vs");
  assert.deepEqual(
    ev.params.find((p) => p.name === "engagement_time_msec"),
    { name: "engagement_time_msec", shortName: "_et", raw: "4199", type: "unknown" },
  );
});

test("surfaces events the SDK rejected", () => {
  const r = parseFirebaseLogcat(YZU);
  assert.equal(r.rejected.length, 1);
  assert.equal(r.rejected[0].eventName, "age-requested");
  assert.equal(r.rejected[0].appId, PKG);
  // …and the SDK's own replacement error event
  const err = r.events.find((e) => e.eventName === "error" && e.appId === PKG)!;
  assert.equal(err.params.find((p) => p.name === "ga_error_value")!.raw, "age-requested");
});

test("upload batch dumps yield typed parameters", () => {
  const batch = parseFirebaseLogcat(YZU).events.filter((e) => e.source === "upload_batch");
  assert.equal(batch.length, 1);
  assert.equal(batch[0].appId, "com.android.vending");
  assert.equal(batch[0].attribution, "batch_app_id");
  assert.equal(typeof batch[0].timestampMillis, "number");
  assert.deepEqual(batch[0].params.map((p) => [p.name, p.type]), [
    ["ga_event_origin", "string"],
    ["previous_app_version", "string"],
  ]);
});

// ---- robustness (synthetic inputs: these test failure handling, not format) --

test("malformed and partial lines become diagnostics, not crashes", () => {
  const text = [
    "garbage line",
    "2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : Logging event: origin=app,name=x,params=Bundle[{a=1", // truncated
    "2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : batch {", // never closed
  ].join("\n");
  const r = parseFirebaseLogcat(text);
  assert.equal(r.events.length, 0);
  assert.deepEqual(r.diagnostics.map((d) => d.code).sort(), ["truncated_batch", "unrecognised_line", "unparsed_logging_event"].sort());
});

test("an event with no preceding service context is unattributed and low confidence", () => {
  const r = parseFirebaseLogcat(
    "2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : Logging event: origin=app,name=x,params=Bundle[{}]",
  );
  assert.equal(r.events[0].attribution, "unknown");
  assert.equal(r.events[0].confidence, "low");
  assert.deepEqual(r.events[0].params, []);
});

test("bundle splitter only splits on ', key=' and flags ambiguous commas", () => {
  const { params, warnings } = parseBundleBody("a=x, y, b=2");
  assert.deepEqual(params.map((p) => [p.name, p.raw]), [["a", "x, y"], ["b", "2"]]);
  assert.equal(warnings.length, 1);
});

test("recognises all three logcat line formats", () => {
  assert.equal(parseLogcatLine("12-03 11:15:49.049 V/FA-SVC  ( 3712): hi", 1)?.pid, 3712);
  assert.equal(parseLogcatLine("12-03 11:15:49.049  3712  6447 V FA-SVC  : hi", 1)?.tid, 6447);
  assert.equal(parseLogcatLine("2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : hi", 1)?.zone, "-0600");
});
