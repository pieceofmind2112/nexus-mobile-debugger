import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseFirebaseSyslog } from "./parse-firebase-syslog.ts";

const FIXTURE = readFileSync(
  fileURLToPath(new URL("../../fixtures/ios/cfa-play-testflight-build423_firebase_idevicesyslog.log", import.meta.url)),
  "utf8",
);

test("reads every record of the real capture", () => {
  const r = parseFirebaseSyslog(FIXTURE);
  assert.deepEqual(r.orphanLines, []);
  assert.equal(r.events.length, 16);
  assert.ok(r.events.every((e) => e.warnings.length === 0));
  assert.ok(r.events.every((e) => e.process === "CFAPlay" && e.sdkVersion === "12.12.0"));
});

test("parses a custom event exactly as logged", () => {
  const ev = parseFirebaseSyslog(FIXTURE).events.find((e) => e.eventName === "cowz_world_start")!;
  assert.equal(ev.origin, "app");
  const p = Object.fromEntries(ev.params.map((x) => [x.name, x.raw]));
  assert.equal(p.entry_point, "utility nav");
  assert.equal(p.first_time_user, "False");
  assert.equal(p.timestamp, "1/1/0001 12:00:00 AM +00:00");
  assert.equal(p.ga_screen_id, "-8892007173617444832");
  assert.ok(ev.params.every((x) => x.type === "unknown"));
});

test("keeps empty values and reserved short names", () => {
  const ev = parseFirebaseSyslog(FIXTURE).events.find((e) => e.eventName === "activity_start")!;
  assert.equal(ev.params.find((p) => p.name === "component")!.raw, "");
  const sv = parseFirebaseSyslog(FIXTURE).events.find((e) => e.eventName === "screen_view")!;
  assert.equal(sv.shortName, "_vs");
});

test("links the SDK's final 'Event logged' record and detects debug mode", () => {
  const ev = parseFirebaseSyslog(FIXTURE).events[0];
  assert.equal(ev.debugMode, true);
  assert.ok(ev.loggedParams);
  const added = ev.loggedParams!.map((p) => p.shortName).filter((s) => s === "_dbg" || s === "_r");
  assert.deepEqual(added.sort(), ["_dbg", "_r"]);
});

test("a truncated record is flagged, not dropped", () => {
  const text = [
    "Dec  3 11:25:23.407310 App(UnityFramework)[1] <Debug>: 12.12.0 - [FirebaseAnalytics][I-ACS023051] Logging event: origin, name, params: app, x, {",
    "    a = 1;",
  ].join("\n");
  const ev = parseFirebaseSyslog(text).events[0];
  assert.equal(ev.params.length, 1);
  assert.match(ev.warnings[0], /not closed/);
});
