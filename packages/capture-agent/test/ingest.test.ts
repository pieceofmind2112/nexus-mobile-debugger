import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { LineSplitter, NormalizedEventSchema } from "@nexus-mobile/event-engine";
import { openDatabase } from "../src/db/database.ts";
import { Repository } from "../src/db/repository.ts";
import { SessionIngest } from "../src/services/ingest.ts";
import { FIXTURE, PKG, SERIAL } from "./helpers/fake-adb.ts";

const TEXT = readFileSync(FIXTURE, "utf8");

function setup() {
  const db = openDatabase(":memory:");
  const repo = new Repository(db);
  const now = new Date().toISOString();
  repo.upsertDevice({ id: SERIAL, platform: "android", model: "SM-G991U1", osVersion: "Android 15" }, now);
  repo.createSession({
    id: "ses_test", deviceId: SERIAL, appIdentifier: PKG, appVersion: "2026.6.1", appVersionCode: "422", androidUser: 0,
    startedAt: now, deviceStartEpochMs: 0, collectorCommand: ["adb"], parserVersion: "test", logTagsBefore: {},
  });
  const ingest = new SessionIngest(repo, {
    sessionId: "ses_test", packageName: PKG, androidUser: 0,
    device: { id: SERIAL, model: "SM-G991U1", osVersion: "Android 15" },
    app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
  });
  return { db, repo, ingest };
}

describe("ingesting the real Galaxy capture", () => {
  const { db, repo, ingest } = setup();
  // Feed it the way a live stream arrives: uneven chunks that split lines.
  const splitter = new LineSplitter();
  for (let i = 0; i < TEXT.length; i += 113) ingest.handleLines(splitter.push(TEXT.slice(i, i + 113)));
  const tail = splitter.takeTail();
  if (tail) ingest.handleLines([tail]);
  ingest.flush();

  test("every line is persisted as a raw record, in order", () => {
    const raw = repo.listRaw("ses_test", { limit: 5000, afterId: 0 });
    expect(raw.map((r) => r.raw_text)).toEqual(TEXT.split("\n").filter((l) => l !== ""));
    expect(raw.every((r) => r.parse_status !== "pending")).toBe(true);
  });

  test("only com.chickfila.play events (personal profile) are stored, each schema-valid", () => {
    expect(ingest.counts.events).toBe(26);
    const events = repo.listEvents("ses_test", { limit: 1000, offset: 0 });
    expect(events).toHaveLength(26);
    for (const e of events) {
      expect(NormalizedEventSchema.parse(e)).toEqual(e);
      expect(e.app.packageName).toBe(PKG);
      expect(e.app.gmpAppId).toBe("1:000000000001:android:0000000000000001");
    }
    // Play Store: 2 real-time lines (one from the work profile) + 1 upload dump event.
    expect(ingest.counts.otherAppEvents).toBe(3);
  });

  test("each event links to its raw evidence: context lines and the Logging event line", () => {
    for (const e of repo.listEvents("ses_test", { limit: 1000, offset: 0 })) {
      const ev = repo.eventEvidence(e.id);
      expect(ev.map((x) => x.rawRecordId)).toEqual(e.capture.rawRecordIds);
      const line = ev.find((x) => x.role === "event")!;
      expect(line.rawText).toContain(`Logging event: origin=${e.origin},name=${e.eventShortName ? `${e.eventName}(${e.eventShortName})` : e.eventName},`);
      expect(ev.some((x) => x.role === "context" && /Parsed config/.test(x.rawText))).toBe(true);
    }
  });

  test("parameter values are the exact logged text, typed unknown", () => {
    const ev = repo.listEvents("ses_test", { limit: 1000, offset: 0, name: "cowz_world_activity_complete" })[0];
    const p = Object.fromEntries(ev.parameters.map((x) => [x.name, x]));
    expect(p.golden_acorns_found).toEqual({ name: "golden_acorns_found", rawValue: "True", type: "unknown", typeSource: "log_text" });
    expect(p.timestamp.rawValue).toBe("1/1/0001 12:00:00 AM +00:00");
  });

  test("the SDK-rejected event is stored with both raw lines", () => {
    const rej = repo.listRejected("ses_test");
    expect(rej).toHaveLength(1);
    expect(rej[0].event_name).toBe("age-requested");
    expect(rej[0].evidence.map((x) => x.rawText.split(" : ")[1])).toEqual([
      "Name must consist of letters, digits or _ (underscores). Type, name: event, age-requested",
      "Invalid public event name. Event will not be logged (FE): age-requested",
    ]);
  });

  test("raw lines of other apps are marked, not dropped; the unmatched upload dump is a diagnostic", () => {
    const counts = repo.rawStatusCounts("ses_test");
    expect(counts.other_app).toBeGreaterThan(0);
    expect(counts.event).toBe(26);
    expect(counts.rejected_event).toBe(2);
    const diags = repo.listDiagnostics("ses_test");
    // The Play Store dump belongs to another app, so it is "other_app", not a CFA diagnostic.
    expect(diags.filter((d) => d.code === "batch_event_unmatched")).toHaveLength(0);
    expect(diags.filter((d) => d.severity === "error")).toHaveLength(0);
  });

  test("deleting the session removes everything that belongs to it", () => {
    expect(repo.deleteSession("ses_test")).toBe(true);
    for (const t of ["raw_records", "events", "event_raw_records", "rejected_events", "diagnostics"]) {
      expect((db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n).toBe(0);
    }
  });
});

describe("work-profile and partial input", () => {
  test("an event for the target package from another Android user is not stored and is explained", () => {
    const { repo, ingest } = setup();
    // Same Play Store attribution sequence, re-targeted at the Play Store package to use the real user-10 line.
    const lines = TEXT.split("\n").filter((l) => l !== "");
    const ing = new SessionIngest(repo, {
      sessionId: "ses_test", packageName: "com.android.vending", androidUser: 0,
      device: { id: SERIAL }, app: { packageName: "com.android.vending" },
    });
    ing.handleLines(lines);
    expect(ing.counts.events).toBe(1); // the user-0 line
    // The user-10 real-time line and the user-10 upload dump are both explained, not stored.
    const notes = repo.listDiagnostics("ses_test").filter((d) => d.code === "other_profile_event").map((d) => String(d.message));
    expect(notes).toEqual([
      "app_update for com.android.vending came from Android user 10, not 0; not stored as an event",
      "app_update for com.android.vending came from Android user 10, not 0; not stored as an event",
    ]);
    void ingest;
  });

  test("a partial trailing line is kept as raw evidence and flagged", () => {
    const { repo, ingest } = setup();
    ingest.handlePartial("2026-12-03 11:15:49.049 -0600 10248  3712  6447 V FA-SVC  : Logging ev");
    const raw = repo.listRaw("ses_test", { limit: 10, afterId: 0 });
    expect(raw.map((r) => r.parse_status)).toEqual(["partial_line"]);
    expect(repo.listDiagnostics("ses_test").map((d) => d.code)).toEqual(["partial_line"]);
  });
});
