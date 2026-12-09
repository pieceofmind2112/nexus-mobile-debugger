/**
 * Milestone 19: richer sequence checks. The version 2 format, every condition
 * check, exact decimal comparison, conditions on an earlier step, and near
 * misses.
 *
 * Real events come from the redacted Galaxy S21 fixture (CFA Play), parsed and
 * normalized by the agent's own code. Events made up by a test are labelled
 * SYNTHETIC.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  checkCondition,
  checkSequence,
  compareDecimalText,
  conditionText,
  evaluateSequence,
  newSequence,
  normalizeAndroidEvent,
  NormalizedEventSchema,
  parseFirebaseLogcat,
  SEQUENCE_FORMAT_VERSION,
  SequenceTestResultSchema,
  stepMatches,
  type NormalizedEvent,
  type Sequence,
  type SequenceCondition,
  type SequenceStep,
} from "../src/index.ts";

const PKG = "com.chickfila.play";
const fixture = (p: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${p}`, import.meta.url)), "utf8");

const REAL: NormalizedEvent[] = parseFirebaseLogcat(fixture("cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log"))
  .events.filter((e) => e.appId === PKG && e.source === "logging_event_line")
  .map((e, i) =>
    NormalizedEventSchema.parse(
      normalizeAndroidEvent(e, {
        id: `evt_${String(i).padStart(3, "0")}`,
        sessionId: "ses_s21",
        device: { id: "R5CR206FTHB", model: "SM-G991U1", osVersion: "Android 15" },
        app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
        receivedAt: new Date(Date.UTC(2026, 11, 3, 17, 15, 40) + i).toISOString(),
        parserVersion: "test",
      }),
    ),
  );

let synthCount = 0;
/** SYNTHETIC: an event with this name, device time (ms) and parameters. */
function ev(name: string, ms: number, params: Record<string, string> = {}): NormalizedEvent {
  const t = REAL[0];
  return {
    ...t,
    id: `evt_syn_${String(synthCount++).padStart(5, "0")}`,
    sessionId: "ses_syn",
    eventName: name,
    eventShortName: undefined,
    timestamps: { ...t.timestamps, deviceEpochMs: 1_800_000_000_000 + ms },
    parameters: Object.entries(params).map(([n, v]) => ({ name: n, rawValue: v, type: "unknown" as const, typeSource: "log_text" as const })),
  };
}

const seq = (steps: Array<string | SequenceStep>, o: Partial<Sequence> = {}): Sequence => ({
  ...newSequence(PKG, "test"),
  steps: steps.map((s) => (typeof s === "string" ? { eventName: s } : s)),
  ...o,
});
const issues = (s: Sequence) => {
  const r = checkSequence(s);
  return r.ok ? [] : r.issues;
};
const one = (c: SequenceCondition) => seq([{ eventName: "a", conditions: [c] }]);
/** `checkCondition` on a SYNTHETIC event `x` with these parameters. */
const run = (c: SequenceCondition, params: Record<string, string>) => checkCondition(ev("x", 0, params), c);

describe("format version 2", () => {
  test("new sequences are version 2; version 1 files are read and upgraded", () => {
    expect(newSequence(PKG).formatVersion).toBe(2);
    expect(SEQUENCE_FORMAT_VERSION).toBe(2);
    const v1 = {
      ...newSequence(PKG, "old"),
      formatVersion: 1,
      steps: [
        { eventName: "screen_view", label: "Home", conditions: [{ parameter: "ga_screen", equals: "Home", ignoreCase: true }, { parameter: "item_id" }] },
        { eventName: "purchase", conditions: [{ parameter: "value", equals: "" }] },
        { eventName: "add_to_cart" },
      ],
    };
    const r = checkSequence(v1);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.formatVersion).toBe(2);
    expect(r.value.steps).toEqual([
      {
        eventName: "screen_view",
        label: "Home",
        conditions: [
          { parameter: "ga_screen", check: "equals", value: "Home", ignoreCase: true },
          { parameter: "item_id", check: "present" },
        ],
      },
      { eventName: "purchase", conditions: [{ parameter: "value", check: "equals", value: "" }] },
      { eventName: "add_to_cart" },
    ]);
    // The upgrade is stable: checking the result again gives the same document.
    expect(checkSequence(r.value)).toEqual({ ok: true, value: r.value });
  });

  test("a version 1 shape inside a version 2 file is refused", () => {
    const r = checkSequence(seq([{ eventName: "a", conditions: [{ parameter: "x", equals: "1" } as unknown as SequenceCondition] }]));
    expect(r.ok).toBe(false);
    expect(checkSequence({ ...newSequence(PKG), formatVersion: 3 })).toMatchObject({ ok: false, code: "unsupported_version", issues: [expect.stringContaining("reads 1 and 2")] });
  });

  test("every check validates its own fields", () => {
    expect(issues(one({ parameter: "x", check: "contains", value: "" }))).toEqual(["Step 1, condition 1, value: is empty"]);
    expect(issues(one({ parameter: "x", check: "one_of", values: [] }))).toEqual(["Step 1, condition 1, values: needs at least one value"]);
    expect(issues(one({ parameter: "x", check: "one_of", values: ["USD", "EUR", "USD"] }))).toEqual(['Step 1, condition 1, value 3: "USD" is listed twice']);
    expect(issues(one({ parameter: "x", check: "pattern", pattern: "menu_(" }))[0]).toMatch(/^Step 1, condition 1, pattern: invalid regular expression: /);
    expect(issues(one({ parameter: "x", check: "number", op: "gt" }))).toEqual(["Step 1, condition 1, value: > needs a value"]);
    expect(issues(one({ parameter: "x", check: "number", op: "gt", value: "1e3" }))).toEqual(["Step 1, condition 1, value: is not a plain decimal number (like 10, -2 or 0.5)"]);
    expect(issues(one({ parameter: "x", check: "number", op: "between", min: "10", max: "2" }))).toEqual(["Step 1, condition 1, max: is below min (10)"]);
    expect(issues(one({ parameter: "x", check: "number", op: "between", value: "1" }))).toEqual([
      "Step 1, condition 1, value: between takes min and max, not value",
      "Step 1, condition 1, min: between needs min",
      "Step 1, condition 1, max: between needs max",
    ]);
    expect(issues(one({ parameter: "x", check: "number", op: "lte", value: "1", max: "3" }))).toEqual(["Step 1, condition 1, max: max only applies to between"]);
    expect(issues(one({ parameter: "x", check: "equals", value: "" }))).toEqual([]);
    expect(issues(one({ parameter: "x", check: "nope" } as unknown as SequenceCondition))).toHaveLength(1);
  });

  test("same as step must refer to an earlier step", () => {
    const s = seq([
      { eventName: "a", conditions: [{ parameter: "id", check: "same_as_step", step: 1 }] },
      { eventName: "b", conditions: [{ parameter: "id", check: "same_as_step", step: 1 }] },
      { eventName: "c", conditions: [{ parameter: "id", check: "same_as_step", step: 3 }] },
    ]);
    expect(issues(s)).toEqual(["Step 1, condition 1, step: must refer to an earlier step (this is step 1)", "Step 3, condition 1, step: must refer to an earlier step (this is step 3)"]);
  });

  test("two conditions on one parameter are allowed; the same condition twice is not", () => {
    const both = seq([{ eventName: "a", conditions: [{ parameter: "s", check: "contains", value: "menu_" }, { parameter: "s", check: "not_equals", value: "menu_debug" }] }]);
    expect(issues(both)).toEqual([]);
    // Key order does not hide a repeat.
    const twice = seq([
      {
        eventName: "a",
        conditions: [
          { parameter: "s", check: "equals", value: "x", ignoreCase: true },
          { ignoreCase: true, value: "x", check: "equals", parameter: "s" },
        ],
      },
    ]);
    expect(issues(twice)).toEqual(["Step 1, condition 2: the same condition is listed twice"]);
  });
});

describe("checks", () => {
  test("present and absent", () => {
    expect(run({ parameter: "a", check: "present" }, { a: "" })).toEqual({ ok: true });
    expect(run({ parameter: "a", check: "present" }, {})).toEqual({ ok: false, reason: "not logged", loggedValue: null });
    expect(run({ parameter: "a", check: "absent" }, {})).toEqual({ ok: true });
    expect(run({ parameter: "a", check: "absent" }, { a: "1" })).toEqual({ ok: false, reason: "logged", loggedValue: "1" });
  });

  test("every value check needs the parameter, not equal included", () => {
    const checks: SequenceCondition[] = [
      { parameter: "a", check: "equals", value: "1" },
      { parameter: "a", check: "not_equals", value: "1" },
      { parameter: "a", check: "contains", value: "1" },
      { parameter: "a", check: "one_of", values: ["1"] },
      { parameter: "a", check: "pattern", pattern: ".*" },
      { parameter: "a", check: "number", op: "gte", value: "0" },
    ];
    for (const c of checks) expect(run(c, {})).toEqual({ ok: false, reason: "not logged", loggedValue: null });
  });

  test("equals, not equals and contains, with and without case", () => {
    expect(run({ parameter: "a", check: "equals", value: "Home" }, { a: "home" })).toEqual({ ok: false, reason: 'does not equal "Home"', loggedValue: "home" });
    expect(run({ parameter: "a", check: "equals", value: "Home", ignoreCase: true }, { a: "home" }).ok).toBe(true);
    expect(run({ parameter: "a", check: "not_equals", value: "menu_debug" }, { a: "menu_debug" })).toEqual({ ok: false, reason: 'equals "menu_debug"', loggedValue: "menu_debug" });
    expect(run({ parameter: "a", check: "not_equals", value: "menu_debug" }, { a: "MENU_DEBUG" }).ok).toBe(true);
    expect(run({ parameter: "a", check: "not_equals", value: "menu_debug", ignoreCase: true }, { a: "MENU_DEBUG" })).toMatchObject({ ok: false, reason: 'equals "menu_debug" (any case)' });
    expect(run({ parameter: "a", check: "contains", value: "promo" }, { a: "spring_promo_2" }).ok).toBe(true);
    expect(run({ parameter: "a", check: "contains", value: "promo" }, { a: "SPRING_PROMO" })).toMatchObject({ ok: false, reason: 'does not contain "promo"' });
    expect(run({ parameter: "a", check: "contains", value: "promo", ignoreCase: true }, { a: "SPRING_PROMO" }).ok).toBe(true);
  });

  test("one of a list", () => {
    const c: SequenceCondition = { parameter: "currency", check: "one_of", values: ["USD", "EUR", "GBP"] };
    expect(run(c, { currency: "EUR" }).ok).toBe(true);
    expect(run(c, { currency: "usd" })).toEqual({ ok: false, reason: "is not one of the 3 values", loggedValue: "usd" });
    expect(run({ ...c, ignoreCase: true }, { currency: "usd" }).ok).toBe(true);
    expect(run({ parameter: "a", check: "one_of", values: ["x"] }, { a: "y" })).toMatchObject({ reason: "is not one of the 1 value" });
  });

  test("pattern: the whole value, unicode, case, and the input cap", () => {
    const c: SequenceCondition = { parameter: "s", check: "pattern", pattern: "menu_.*" };
    expect(run(c, { s: "menu_featured" }).ok).toBe(true);
    expect(run(c, { s: "x_menu_featured" })).toEqual({ ok: false, reason: "does not match /menu_.*/", loggedValue: "x_menu_featured" });
    expect(run({ parameter: "s", check: "pattern", pattern: "menu|home" }, { s: "menu_x" }).ok).toBe(false);
    expect(run({ ...c, ignoreCase: true }, { s: "MENU_x" }).ok).toBe(true);
    expect(run({ parameter: "s", check: "pattern", pattern: "\\p{L}+" }, { s: "café" }).ok).toBe(true);
    const long = "menu_" + "a".repeat(1000);
    expect(run(c, { s: long })).toEqual({ ok: false, reason: "longer than 1,000 characters; not tested", loggedValue: long });
  });

  test("numbers: plain decimal text only, never coerced", () => {
    const gt0: SequenceCondition = { parameter: "value", check: "number", op: "gt", value: "0" };
    expect(run(gt0, { value: "4.99" }).ok).toBe(true);
    expect(run(gt0, { value: "0.00" })).toEqual({ ok: false, reason: "is not > 0", loggedValue: "0.00" });
    for (const t of ["", " 1", "1 ", "+1", "1e3", "1,000", "0x10", ".5", "5.", "NaN", "Infinity", '"5"', "1".repeat(101)]) {
      expect(run(gt0, { value: t })).toEqual({ ok: false, reason: "is not a plain number", loggedValue: t });
    }
    const between: SequenceCondition = { parameter: "value", check: "number", op: "between", min: "1", max: "10" };
    expect(run(between, { value: "1" }).ok).toBe(true);
    expect(run(between, { value: "10.000" }).ok).toBe(true);
    expect(run(between, { value: "10.001" })).toMatchObject({ ok: false, reason: "is not between 1 and 10" });
    expect(run({ parameter: "v", check: "number", op: "eq", value: "5" }, { v: "5.0" }).ok).toBe(true);
    expect(run({ parameter: "v", check: "number", op: "eq", value: "5" }, { v: "005" }).ok).toBe(true);
    expect(run({ parameter: "v", check: "number", op: "lte", value: "-1" }, { v: "-1" }).ok).toBe(true);
    expect(run({ parameter: "v", check: "number", op: "lt", value: "-1" }, { v: "-1" })).toMatchObject({ reason: "is not < -1" });
    expect(run({ parameter: "v", check: "number", op: "gte", value: "3" }, { v: "2" })).toMatchObject({ reason: "is not ≥ 3" });
  });

  test("decimal comparison is exact: beyond 2^53, signs, -0, fractions", () => {
    // Real: the S21 fixture logs screen ids beyond Number.MAX_SAFE_INTEGER.
    const screenId = REAL.flatMap((e) => e.parameters).find((p) => p.name === "ga_screen_id" && p.rawValue.length >= 18)!.rawValue;
    expect(Number(screenId) > Number.MAX_SAFE_INTEGER).toBe(true);
    const plusOne = (BigInt(screenId) + 1n).toString();
    expect(Number(screenId) === Number(plusOne)).toBe(true); // floats cannot tell them apart
    expect(compareDecimalText(screenId, plusOne)).toBe(-1);
    expect(compareDecimalText(plusOne, screenId)).toBe(1);
    expect(compareDecimalText("-8892007173617444836", "-8892007173617444835")).toBe(-1);
    expect(compareDecimalText("-0", "0")).toBe(0);
    expect(compareDecimalText("-0.000", "0")).toBe(0);
    expect(compareDecimalText("1.5", "1.50")).toBe(0);
    expect(compareDecimalText("1.05", "1.5")).toBe(-1);
    expect(compareDecimalText("-1.05", "-1.5")).toBe(1);
    expect(compareDecimalText("10", "9.999")).toBe(1);
    expect(compareDecimalText("-2", "1")).toBe(-1);
    expect(compareDecimalText("0007", "7")).toBe(0);
  });

  test("text of every check", () => {
    const step: SequenceStep = {
      eventName: "purchase",
      conditions: [
        { parameter: "coupon", check: "absent" },
        { parameter: "s", check: "not_equals", value: "x" },
        { parameter: "name", check: "contains", value: "promo", ignoreCase: true },
        { parameter: "currency", check: "one_of", values: ["USD", "EUR", "GBP"] },
        { parameter: "c2", check: "one_of", values: ["a", "b", "c", "d", "e"] },
        { parameter: "firebase_screen", check: "pattern", pattern: "menu_.*" },
        { parameter: "value", check: "number", op: "gte", value: "10" },
        { parameter: "value", check: "number", op: "between", min: "1", max: "10" },
        { parameter: "item_id", check: "same_as_step", step: 1 },
        { parameter: "id", check: "same_as_step", step: 2, stepParameter: "item_id" },
      ],
    };
    expect(conditionText(step)).toBe(
      'coupon absent, s ≠ "x", name contains "promo" (any case), currency one of "USD", "EUR", "GBP", c2 one of 5 values, firebase_screen matches /menu_.*/, value ≥ 10, value between 1 and 10, item_id = step 1\'s item_id, id = step 2\'s item_id',
    );
  });
});

describe("conditions on an earlier step", () => {
  const journey = seq([
    { eventName: "view_item", conditions: [{ parameter: "item_id", check: "present" }] },
    "add_to_cart",
    { eventName: "purchase", conditions: [{ parameter: "item_id", check: "same_as_step", step: 1 }, { parameter: "cart_item", check: "same_as_step", step: 2, stepParameter: "item_id", ignoreCase: true }] },
  ]);

  test("the same value carries through the journey", () => {
    const r = evaluateSequence([ev("view_item", 0, { item_id: "SKU1" }), ev("add_to_cart", 10, { item_id: "sku1" }), ev("purchase", 20, { item_id: "SKU1", cart_item: "SKU1" })], journey);
    expect(r.summary).toMatchObject({ attempts: 1, passed: 1 });
  });

  test("a different value does not match, and is a near miss", () => {
    const events = [ev("view_item", 0, { item_id: "SKU1" }), ev("add_to_cart", 10, { item_id: "SKU1" }), ev("purchase", 20, { item_id: "SKU2", cart_item: "sku1" })];
    const r = evaluateSequence(events, journey);
    const a = r.attempts[0];
    expect(a.status).toBe("failed");
    expect(a.steps[2]).toEqual({
      step: 2,
      status: "missing",
      eventId: null,
      nearMisses: { total: 1, events: [{ eventId: events[2].id, eventName: "purchase", failed: [{ condition: 0, reason: "does not equal step 1's item_id", loggedValue: "SKU2", comparedValue: "SKU1" }] }] },
    });
    expect(SequenceTestResultSchema.parse(r)).toEqual(r);
  });

  test("a skipped referenced step cannot be compared with", () => {
    const events = [ev("view_item", 0, { item_id: "SKU1" }), ev("purchase", 10, { item_id: "SKU1", cart_item: "SKU1" })];
    const a = evaluateSequence(events, journey).attempts[0];
    expect(a.steps.map((s) => s.status)).toEqual(["matched", "missing", "missing"]);
    expect(a.steps[2].nearMisses?.events[0].failed).toEqual([{ condition: 1, reason: "step 2 was not matched in this attempt", loggedValue: "SKU1" }]);
  });

  test("the earlier step's event did not log the parameter", () => {
    const events = [ev("view_item", 0, { item_id: "SKU1" }), ev("add_to_cart", 10), ev("purchase", 20, { item_id: "SKU1", cart_item: "SKU1" })];
    const a = evaluateSequence(events, journey).attempts[0];
    expect(a.steps[2].nearMisses?.events[0].failed).toEqual([{ condition: 1, reason: "step 2 did not log item_id", loggedValue: "SKU1" }]);
  });

  test("each attempt compares with its own earlier steps", () => {
    const events = [
      ev("view_item", 0, { item_id: "A" }),
      ev("add_to_cart", 10, { item_id: "A" }),
      ev("purchase", 20, { item_id: "A", cart_item: "A" }),
      ev("view_item", 30, { item_id: "B" }),
      ev("add_to_cart", 40, { item_id: "B" }),
      ev("purchase", 50, { item_id: "A", cart_item: "B" }),
    ];
    const r = evaluateSequence(events, journey);
    expect(r.attempts.map((a) => a.status)).toEqual(["passed", "failed"]);
  });

  test("without a context, a step with a cross-step condition does not match", () => {
    expect(stepMatches(ev("purchase", 0, { item_id: "A", cart_item: "A" }), journey.steps[2])).toBe(false);
  });
});

describe("near misses", () => {
  const home = seq([{ eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "home" }] }, { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "checkout" }, { parameter: "value", check: "number", op: "gt", value: "0" }] }]);

  test("listed on a missing step: at most 3, all counted; events tied to a step are not candidates", () => {
    const events = [
      ev("screen_view", 0, { ga_screen: "home" }),
      ev("screen_view", 10, { ga_screen: "Checkout", value: "5" }),
      ev("screen_view", 20, { ga_screen: "checkout", value: "0" }),
      ev("screen_view", 30, { ga_screen: "checkout_v2", value: "x" }),
      ev("screen_view", 40, { ga_screen: "CHECKOUT" }),
    ];
    const r = evaluateSequence(events, home);
    const s = r.attempts[0].steps[1];
    expect(s.status).toBe("missing");
    expect(s.nearMisses?.total).toBe(4);
    expect(s.nearMisses?.events.map((e) => e.eventId)).toEqual([events[1].id, events[2].id, events[3].id]);
    expect(s.nearMisses?.events[2].failed).toEqual([
      { condition: 0, reason: 'does not equal "checkout"', loggedValue: "checkout_v2" },
      { condition: 1, reason: "is not a plain number", loggedValue: "x" },
    ]);
    // The step-1 event (same name) is tied to a step, so it is not listed.
    expect(s.nearMisses?.events.some((e) => e.eventId === events[0].id)).toBe(false);
    expect(r.attempts[0].steps[0].nearMisses).toBeUndefined();
  });

  test("also on a waiting step while the capture is open, and not on a step without conditions", () => {
    const events = [ev("screen_view", 0, { ga_screen: "home" }), ev("screen_view", 10, { ga_screen: "checkout", value: "-1" })];
    const s = evaluateSequence(events, home, { open: true }).attempts[0].steps[1];
    expect(s.status).toBe("waiting");
    expect(s.nearMisses?.events[0].failed).toEqual([{ condition: 1, reason: "is not > 0", loggedValue: "-1" }]);
    const plain = evaluateSequence([ev("a", 0), ev("c", 10)], seq(["a", "b"]));
    expect(plain.attempts[0].steps[1]).toEqual({ step: 1, status: "missing", eventId: null });
  });

  test("without an attempt: counts and near misses use the step's own conditions only", () => {
    const s = seq([
      { eventName: "view_item", conditions: [{ parameter: "item_id", check: "pattern", pattern: "SKU\\d+" }] },
      { eventName: "purchase", conditions: [{ parameter: "item_id", check: "same_as_step", step: 1 }, { parameter: "value", check: "number", op: "gt", value: "0" }] },
    ]);
    const events = [ev("view_item", 0, { item_id: "sku1" }), ev("purchase", 10, { item_id: "x", value: "5" }), ev("purchase", 20, { value: "0" })];
    const r = evaluateSequence(events, s);
    expect(r.attempts).toEqual([]);
    expect(r.stepCounts).toEqual([0, 1]);
    expect(r.stepNearMisses).toEqual([{ total: 1, events: [{ eventId: events[0].id, eventName: "view_item", failed: [{ condition: 0, reason: "does not match /SKU\\d+/", loggedValue: "sku1" }] }] }, null]);
    expect(SequenceTestResultSchema.parse(r)).toEqual(r);
  });

  test("a result without the new fields (Milestone 18) still parses", () => {
    const old = { windowEventCount: 0, beforeFirstAttempt: 0, attempts: [], summary: { attempts: 0, passed: 0, failed: 0, inProgress: 0 }, stepCounts: [0] };
    expect(SequenceTestResultSchema.parse(old)).toEqual(old);
  });

  test("on the real S21 capture: a wrong expected screen shows what was logged", () => {
    const s = seq([
      { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured" }] },
      { eventName: "screen_view", conditions: [{ parameter: "ga_screen", check: "equals", value: "menu_featured_typo" }] },
    ]);
    const r = evaluateSequence(REAL, s);
    const misses = r.attempts.flatMap((a) => a.steps[1].nearMisses?.events ?? []);
    expect(misses.length).toBeGreaterThan(0);
    for (const m of misses) {
      expect(m.failed[0].reason).toBe('does not equal "menu_featured_typo"');
      const real = REAL.find((e) => e.id === m.eventId)!;
      expect(m.failed[0].loggedValue).toBe(real.parameters.find((p) => p.name === "ga_screen")!.rawValue);
    }
  });
});

describe("size", () => {
  test("20,000 SYNTHETIC events × 50 steps with every check kind", () => {
    const names = Array.from({ length: 50 }, (_, i) => `e${i}`);
    const kinds = (i: number): SequenceCondition[] => {
      switch (i % 8) {
        case 0:
          return [{ parameter: "i", check: "present" }];
        case 1:
          return [{ parameter: "nope", check: "absent" }, { parameter: "s", check: "not_equals", value: "zzz" }];
        case 2:
          return [{ parameter: "s", check: "contains", value: "v", ignoreCase: true }];
        case 3:
          return [{ parameter: "s", check: "one_of", values: Array.from({ length: 20 }, (_, k) => `v${k}`).concat(["v"]) }];
        case 4:
          return [{ parameter: "s", check: "pattern", pattern: "[a-z]+\\d*" }];
        case 5:
          return [{ parameter: "i", check: "number", op: "between", min: "0", max: "100000" }];
        case 6:
          return [{ parameter: "s", check: "same_as_step", step: i }];
        default:
          return [{ parameter: "i", check: "number", op: "gte", value: "0" }];
      }
    };
    const s = seq(names.map((n, i) => ({ eventName: n, conditions: i === 0 ? [] : kinds(i) })));
    expect(checkSequence(s).ok).toBe(true);
    const events: NormalizedEvent[] = [];
    for (let i = 0; i < 20_000; i++) events.push(ev(i % 7 === 3 ? "user_engagement" : names[i % 50], i, { i: String(i), s: i % 11 === 0 ? "x" : "v" }));
    const t0 = performance.now();
    const r = evaluateSequence(events, s);
    const ms = performance.now() - t0;
    console.log(`[m19] 20,000 events × 50 steps, every check: ${ms.toFixed(0)} ms, ${r.summary.attempts} attempts, ${r.summary.passed} passed`);
    expect(r.summary.attempts).toBeGreaterThan(300);
    expect(r.attempts.some((a) => a.steps.some((x) => x.nearMisses))).toBe(true);
    expect(ms).toBeLessThan(4000);
  });
});
