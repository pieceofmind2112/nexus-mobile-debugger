/**
 * QA rule engine (Milestone 4). Real events come from the redacted Galaxy S21
 * fixtures, parsed and normalized by the same code the agent runs. Anything
 * that is not device output is labelled in its name: DERIVED (a real event
 * changed by the test) or SYNTHETIC (model-level data; no real capture has
 * logged nested `items`, docs/technical-spike.md §2.5).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import {
  checkRuleSet,
  defaultRuleSet,
  duplicateSignature,
  evaluateEvent,
  evaluateEvents,
  findDuplicates,
  groupByEvent,
  normalizeAndroidEvent,
  NormalizedEventSchema,
  parseFirebaseLogcat,
  summarize,
  type NormalizedEvent,
  type QaResult,
  type RuleSet,
} from "../src/index.ts";

const PKG = "com.chickfila.play";
const fixture = (p: string) => readFileSync(fileURLToPath(new URL(`../../../fixtures/android/${p}`, import.meta.url)), "utf8");

function realEvents(file: string, sessionId = "ses_a", prefix = "evt_a"): NormalizedEvent[] {
  return parseFirebaseLogcat(fixture(file))
    .events.filter((e) => e.appId === PKG && e.source === "logging_event_line")
    .map((e, i) =>
      NormalizedEventSchema.parse(
        normalizeAndroidEvent(e, {
          id: `${prefix}_${String(i).padStart(3, "0")}`,
          sessionId,
          device: { id: "R5CR206FTHB", model: "SM-G991U1", osVersion: "Android 15" },
          app: { packageName: PKG, versionName: "2026.6.1", versionCode: "422" },
          receivedAt: new Date(Date.UTC(2026, 11, 3, 17, 15, 40) + i).toISOString(),
          parserVersion: "test",
        }),
      ),
    );
}

/** Milestone 0 capture: 26 CFA Play events. */
const M0 = realEvents("cfa-play-2026.6.1_fa_threadtime-year-zone-uid.log");
/** Milestone 1 agent session: 22 CFA Play events, four `appstate` within 21 ms. */
const M1 = realEvents("cfa-play-2026.6.1_agent-session_threadtime-year-zone-uid.log", "ses_b", "evt_b");

const rules = (over: Partial<RuleSet> = {}): RuleSet => ({ ...defaultRuleSet(PKG), ...over });
const only = (rs: QaResult[], check: QaResult["check"]) => rs.filter((r) => r.check === check);
const first = (events: NormalizedEvent[], name: string, origin?: string) => {
  const e = events.find((x) => x.eventName === name && (origin === undefined || x.origin === origin));
  if (!e) throw new Error(`no ${name} in fixture`);
  return e;
};
const raw = (e: NormalizedEvent, name: string) => e.parameters.find((p) => p.name === name)?.rawValue;

/** SYNTHETIC — NOT DEVICE OUTPUT: a real event's envelope with typed purchase parameters, as a typed source would supply them. */
function syntheticPurchase(items: unknown, itemsType: "array" | "string" = "array"): NormalizedEvent {
  const base = first(M0, "screen_view");
  return {
    ...base,
    id: "evt_synthetic_purchase",
    eventName: "purchase",
    eventShortName: undefined,
    origin: "app",
    parameters: [
      { name: "currency", rawValue: "USD", type: "string", value: "USD", typeSource: "upload_batch" },
      { name: "value", rawValue: "129.990", type: "number", value: 129.99, typeSource: "upload_batch" },
      { name: "items", rawValue: "[SYNTHETIC]", type: itemsType, value: items as never, typeSource: "upload_batch" },
    ],
    warnings: [],
  };
}

describe("rule set file: strict validation", () => {
  test("the defaults are a valid rule set and only enable the duplicate heuristic", () => {
    const d = defaultRuleSet(PKG);
    expect(checkRuleSet(d)).toEqual({ ok: true, value: d });
    expect(d.duplicates).toEqual({ enabled: true, windowMs: 1000, ignoreParameters: [] });
    expect(d.eventNameConvention.enabled).toBe(false);
    expect(d.events).toEqual([]);
  });

  test("a rule set reads back unchanged (no defaults filled in)", () => {
    const r = rules({ events: [{ eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed"] }] }] });
    const c = checkRuleSet(JSON.parse(JSON.stringify(r)));
    expect(c.ok && JSON.stringify(c.value)).toBe(JSON.stringify(r));
  });

  test.each([
    ["unknown top-level key", { ...rules(), extra: 1 }, "invalid_rules"],
    ["unknown key in a parameter rule", rules({ events: [{ eventName: "x", parameters: [{ name: "a", required: true, regex: "." } as never] }] }), "invalid_rules"],
    ["a parameter rule that checks nothing", rules({ events: [{ eventName: "x", parameters: [{ name: "a" }] }] }), "invalid_rules"],
    ["ignoreCase without allowedValues", rules({ events: [{ eventName: "x", parameters: [{ name: "a", required: true, ignoreCase: true }] }] }), "invalid_rules"],
    ["two rules for one event", rules({ events: [{ eventName: "x" }, { eventName: "x" }] }), "invalid_rules"],
    ["two rules for one parameter", rules({ events: [{ eventName: "x", parameters: [{ name: "a", required: true }, { name: "a", type: "string" }] }] }), "invalid_rules"],
    ["unknown expected type", rules({ events: [{ eventName: "x", parameters: [{ name: "a", type: "float" as never }] }] }), "invalid_rules"],
    ["custom preset without a pattern", rules({ eventNameConvention: { enabled: true, preset: "custom" } }), "invalid_rules"],
    ["invalid custom pattern", rules({ eventNameConvention: { enabled: true, preset: "custom", pattern: "([a-z" } }), "invalid_rules"],
    ["pattern with a fixed preset", rules({ eventNameConvention: { enabled: true, preset: "snake_case", pattern: "x" } }), "invalid_rules"],
    ["bad app identifier", { ...rules(), appIdentifier: "not a package" }, "invalid_rules"],
    ["not a rule file", { format: "nexus-mobile.session" }, "not_a_rule_set"],
    ["a newer version", { ...rules(), formatVersion: 2 }, "unsupported_version"],
    ["an array", [], "not_a_rule_set"],
  ])("refuses %s", (_label, data, code) => {
    const c = checkRuleSet(data);
    expect(c).toMatchObject({ ok: false, code });
    expect((c as { issues: string[] }).issues.length).toBeGreaterThan(0);
  });

  test("issues name the path of the problem", () => {
    const c = checkRuleSet(rules({ events: [{ eventName: "x", parameters: [{ name: "a", type: "float" as never }] }] }));
    expect(!c.ok && c.issues[0]).toMatch(/^events\.0\.parameters\.0\.type: /);
  });
});

describe("required parameter", () => {
  const sv = first(M1, "screen_view", "app");

  test("present: pass, pointing at the parameter's index", () => {
    const r = evaluateEvent(sv, rules({ events: [{ eventName: "screen_view", parameters: [{ name: "ga_screen", required: true }] }] }));
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({
      eventId: sv.id,
      eventName: "screen_view",
      check: "required",
      status: "pass",
      rulePath: "events[screen_view].parameters[ga_screen].required",
      ruleLabel: "screen_view › ga_screen › required",
      target: { kind: "parameter", name: "ga_screen", index: sv.parameters.findIndex((p) => p.name === "ga_screen") },
    });
  });

  test("matches the short name the SDK logged (`_sn` is ga_screen)", () => {
    const r = evaluateEvent(sv, rules({ events: [{ eventName: "screen_view", parameters: [{ name: "_sn", required: true }] }] }));
    expect(r[0].status).toBe("pass");
  });

  test("missing: fail, naming the parameter, with no index", () => {
    const r = evaluateEvent(sv, rules({ events: [{ eventName: "screen_view", parameters: [{ name: "screen_category", required: true }] }] }));
    expect(r[0]).toMatchObject({ status: "fail", target: { kind: "parameter", name: "screen_category", index: null } });
    expect(r[0].message).toContain("screen_category is missing");
  });

  test("event rules match the event name exactly; other events get no results", () => {
    const r = evaluateEvents(M1, rules({ duplicates: { enabled: false, windowMs: 0, ignoreParameters: [] }, events: [{ eventName: "Screen_View", parameters: [{ name: "x", required: true }] }] }));
    expect(r).toEqual([]);
  });

  test("an optional parameter that is absent gives no result", () => {
    const r = evaluateEvent(sv, rules({ events: [{ eventName: "screen_view", parameters: [{ name: "screen_category", allowedValues: ["a"] }] }] }));
    expect(r).toEqual([]);
  });
});

describe("parameter type: only the type the device stated counts", () => {
  const sv = first(M1, "screen_view", "app");
  const rs = rules({ events: [{ eventName: "screen_view", parameters: [{ name: "engagement_time_msec", type: "integer" }] }] });

  test("real verbose-log events: type unknown, so not checkable (never pass, never fail)", () => {
    const all = evaluateEvents(M0.concat(M1), rules({ duplicates: { enabled: false, windowMs: 0, ignoreParameters: [] }, events: rs.events }));
    const types = only(all, "type");
    expect(types.length).toBeGreaterThan(5);
    expect(types.every((r) => r.status === "not_checkable")).toBe(true);
    expect(types[0].message).toMatch(/type not known/);
  });

  test("the raw value is never coerced, even when it looks like a number", () => {
    const before = JSON.stringify(sv);
    evaluateEvent(sv, rs);
    expect(JSON.stringify(sv)).toBe(before);
    expect(raw(sv, "engagement_time_msec")).toMatch(/^\d+$/);
  });

  // DERIVED: a real event with upload-batch types put on it by the test.
  const typed = (t: "integer" | "number" | "string", value: unknown): NormalizedEvent => ({
    ...sv,
    parameters: sv.parameters.map((p) => (p.name === "engagement_time_msec" ? { ...p, type: t, value: value as never, typeSource: "upload_batch" as const } : p)),
  });

  test("DERIVED typed event: integer passes an integer rule and a number rule", () => {
    expect(evaluateEvent(typed("integer", 182), rs)[0].status).toBe("pass");
    const asNumber = rules({ events: [{ eventName: "screen_view", parameters: [{ name: "engagement_time_msec", type: "number" }] }] });
    expect(evaluateEvent(typed("integer", 182), asNumber)[0].status).toBe("pass");
  });

  test("DERIVED typed event: number fails an integer rule; string fails it", () => {
    expect(evaluateEvent(typed("number", 182.5), rs)[0]).toMatchObject({ status: "fail", expected: "integer" });
    expect(evaluateEvent(typed("string", "182"), rs)[0].message).toBe("type is string (stated by an upload batch dump), expected integer");
  });

  test("DERIVED typed event: reads the stated type, not the value (an integer too large for JS keeps a string value)", () => {
    expect(evaluateEvent(typed("integer", "92233720368547758"), rs)[0].status).toBe("pass");
  });

  test("a parameter typed `unknown` by an upload batch is still not checkable", () => {
    const e = typed("integer", 1);
    e.parameters = e.parameters.map((p) => (p.name === "engagement_time_msec" ? { ...p, type: "unknown" as const } : p));
    expect(evaluateEvent(e, rs)[0].status).toBe("not_checkable");
  });
});

describe("logged text format (a check on the text, not on the type)", () => {
  const sv = first(M1, "screen_view", "app");
  const fmt = (name: string, textFormat: "integer_text" | "decimal_text" | "non_empty_text") =>
    evaluateEvent(sv, rules({ events: [{ eventName: "screen_view", parameters: [{ name, textFormat }] }] }))[0];

  test("real engagement_time_msec text looks like an integer", () => {
    const r = fmt("engagement_time_msec", "integer_text");
    expect(r.status).toBe("pass");
    expect(r.message).toContain("a check on the text, not on the type");
  });

  test("real ga_screen text is not an integer or decimal; it is non-blank", () => {
    expect(fmt("ga_screen", "integer_text").status).toBe("fail");
    expect(fmt("ga_screen", "decimal_text").status).toBe("fail");
    expect(fmt("ga_screen", "non_empty_text").status).toBe("pass");
  });

  test("decimal text accepts integers and decimals; not exponents or a leading +", () => {
    const at = (v: string) => evaluateEvent({ ...sv, parameters: [{ name: "v", rawValue: v, type: "unknown", typeSource: "log_text" }] }, rules({ events: [{ eventName: "screen_view", parameters: [{ name: "v", textFormat: "decimal_text" }] }] }))[0].status;
    expect(["12", "12.50", "-3", "0.5"].map(at)).toEqual(["pass", "pass", "pass", "pass"]);
    expect(["1e3", "+1", ".5", "12.", "", " 1"].map(at)).toEqual(["fail", "fail", "fail", "fail", "fail", "fail"]);
  });
});

describe("allowed values (exact logged text)", () => {
  const states = M1.filter((e) => e.eventName === "appstate");
  const rs = (allowedValues: string[], ignoreCase?: boolean) =>
    rules({ duplicates: { enabled: false, windowMs: 0, ignoreParameters: [] }, events: [{ eventName: "appstate", parameters: [{ name: "state", allowedValues, ...(ignoreCase !== undefined ? { ignoreCase } : {}) }] }] });

  test("real appstate values: resumed, focus gained, focus lost, focus gained", () => {
    expect(states.map((e) => raw(e, "state"))).toEqual(["resumed", "focus gained", "focus lost", "focus gained"]);
    const r = evaluateEvents(states, rs(["resumed", "focus gained", "focus lost"]));
    expect(r.map((x) => x.status)).toEqual(["pass", "pass", "pass", "pass"]);
  });

  test("a value outside the list fails, naming the event and parameter index", () => {
    const r = evaluateEvents(states, rs(["resumed", "paused"]));
    expect(r.map((x) => x.status)).toEqual(["pass", "fail", "fail", "fail"]);
    const f = r[1];
    expect(f).toMatchObject({ eventId: states[1].id, rulePath: "events[appstate].parameters[state].allowedValues", target: { kind: "parameter", name: "state", index: states[1].parameters.findIndex((p) => p.name === "state") } });
    expect(f.expected).toBe(JSON.stringify(["resumed", "paused"]));
  });

  test("case-sensitive by default; ignoreCase folds case", () => {
    expect(evaluateEvents(states.slice(0, 1), rs(["Resumed"]))[0].status).toBe("fail");
    expect(evaluateEvents(states.slice(0, 1), rs(["Resumed"], true))[0].status).toBe("pass");
  });

  test("messages never contain the captured value", () => {
    const r = evaluateEvents(states, rs(["x"]));
    for (const [i, x] of r.entries()) expect(x.message).not.toContain(raw(states[i], "state"));
  });

  test("a real `True` boolean-like text is matched as text", () => {
    const done = first(M1, "cowz_world_activity_complete");
    const r = evaluateEvent(done, rules({ events: [{ eventName: "cowz_world_activity_complete", parameters: [{ name: "golden_acorns_found", allowedValues: ["true", "false"] }] }] }));
    expect(r[0].status).toBe("fail");
  });
});

describe("event name convention", () => {
  const on = (c: Partial<RuleSet["eventNameConvention"]>) => rules({ duplicates: { enabled: false, windowMs: 0, ignoreParameters: [] }, eventNameConvention: { enabled: true, preset: "snake_case", ...c } });

  test("every real CFA Play event name is snake_case", () => {
    const r = evaluateEvents(M0.concat(M1), on({}));
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.status === "pass" && x.check === "event_name" && x.target.kind === "event")).toBe(true);
  });

  test("SDK events (origin auto) are skipped unless checkAutoEvents", () => {
    const auto = first(M1, "screen_view", "auto");
    expect(evaluateEvent(auto, on({}))).toEqual([]);
    expect(evaluateEvent(auto, on({ checkAutoEvents: true }))[0].status).toBe("pass");
  });

  test("custom pattern is matched against the whole name", () => {
    const r = evaluateEvents(M1, on({ preset: "custom", pattern: "cowz_world_[a-z_]+" }));
    const byName = new Map(r.map((x) => [x.eventName, x.status]));
    expect(byName.get("cowz_world_start")).toBe("pass");
    expect(byName.get("appstate")).toBe("fail");
    // `cowz` alone would match a prefix with RegExp.test; whole-name semantics refuse it.
    expect(evaluateEvents(M1, on({ preset: "custom", pattern: "cowz" })).every((x) => x.status === "fail")).toBe(true);
  });

  test("maxLength", () => {
    const e = first(M1, "cowz_world_activity_complete");
    expect(evaluateEvent(e, on({ maxLength: 20 }))[0]).toMatchObject({ status: "fail", message: "event name is 28 characters, more than 20" });
  });

  test("DERIVED: a camelCase name fails snake_case", () => {
    const e = { ...first(M1, "appstate"), eventName: "appState" };
    expect(evaluateEvent(e, on({}))[0]).toMatchObject({ status: "fail", message: "event name does not match snake_case" });
  });
});

describe("ecommerce items structure", () => {
  const itemsRule = (r: NonNullable<RuleSet["events"][number]["items"]>) => rules({ duplicates: { enabled: false, windowMs: 0, ignoreParameters: [] }, events: [{ eventName: "purchase", items: r }] });
  const ga4 = itemsRule({ minItems: 1, requireOneOf: [["item_id", "item_name"]], keyTypes: { price: "number", quantity: "integer" } });

  test("SYNTHETIC typed items that match: one pass", () => {
    const r = evaluateEvent(syntheticPurchase([{ item_id: "SKU-100", price: 129.99, quantity: 1 }, { item_name: "B", price: 5 }]), ga4);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ check: "items_structure", status: "pass", target: { kind: "item", parameter: "items", index: 2, path: "items" } });
  });

  test("SYNTHETIC typed items with problems: one fail per problem, each with its item path", () => {
    const r = evaluateEvent(syntheticPurchase([{ item_id: "A", price: "129.99", quantity: 1.5 }, { coupon: "" }, "SKU-3"]), ga4);
    expect(r.map((x) => [x.status, (x.target as { path: string }).path, x.message])).toEqual([
      ["fail", "items[0].price", "items[0].price is string, expected number"],
      ["fail", "items[0].quantity", "items[0].quantity is number, expected integer"],
      ["fail", "items[1]", "items[1] has none of item_id, item_name"],
      ["fail", "items[2]", "items[2] is string, expected an object"],
    ]);
  });

  test("SYNTHETIC: requiredKeys and minItems", () => {
    expect(evaluateEvent(syntheticPurchase([]), ga4)[0]).toMatchObject({ status: "fail", message: "items has 0 items, fewer than 1" });
    const r = evaluateEvent(syntheticPurchase([{ item_id: "A" }]), itemsRule({ requiredKeys: ["item_id", "quantity"] }));
    expect(r.map((x) => (x.target as { path: string }).path)).toEqual(["items[0].quantity"]);
  });

  test("SYNTHETIC: items whose stated type is not an array fail", () => {
    expect(evaluateEvent(syntheticPurchase("x", "string"), ga4)[0]).toMatchObject({ status: "fail", expected: "array" });
  });

  test("items read from log text only: not checkable, never a failure", () => {
    const e = syntheticPurchase(undefined);
    e.parameters[2] = { name: "items", rawValue: "[{item_id=SKU-100}]", type: "unknown", typeSource: "log_text" };
    const r = evaluateEvent(e, ga4);
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe("not_checkable");
    expect(r[0].message).toContain("no verified log format");
  });

  test("a Java array identity: not checkable, contents not logged", () => {
    const e = syntheticPurchase(undefined);
    e.parameters[2] = { name: "items", rawValue: "[Landroid.os.Bundle;@1a2b3c4", type: "unknown", typeSource: "log_text" };
    expect(evaluateEvent(e, ga4)[0]).toMatchObject({ status: "not_checkable", message: "items was logged as a Java array identity: the items themselves were not logged" });
  });

  test("no items parameter: no structure result (absence is the `required` check's job)", () => {
    const e = syntheticPurchase(undefined);
    e.parameters = e.parameters.slice(0, 2);
    expect(evaluateEvent(e, ga4)).toEqual([]);
  });
});

describe("duplicate-event heuristic (warning only)", () => {
  const dup = { enabled: true, windowMs: 1000, ignoreParameters: [] as string[] };

  test("real near-duplicates with different parameters are not flagged: screen_view 50 ms apart, appstate 6–7 ms apart", () => {
    const r = new Map(findDuplicates(M0.concat(M1), dup).map((x) => [x.eventId, x]));
    expect(r.size).toBe(M0.length + M1.length);
    const sv = M0.filter((e) => e.eventName === "screen_view");
    expect(sv.map((e) => r.get(e.id)?.status)).toEqual(sv.map(() => "pass"));
    // resumed / focus gained / focus lost never match each other.
    const states = M1.filter((e) => e.eventName === "appstate");
    expect(states.map((e) => raw(e, "state"))).toEqual(["resumed", "focus gained", "focus lost", "focus gained"]);
    expect([0, 2].map((i) => r.get(states[i].id)?.status)).toEqual(["pass", "pass"]);
  });

  test("real duplicate-looking emission: the two `focus gained` appstate events (13 ms apart in M1, 956 ms apart in M0) match", () => {
    for (const events of [M1, M0]) {
      const gained = events.filter((e) => e.eventName === "appstate" && raw(e, "state") === "focus gained");
      expect(gained).toHaveLength(2);
      const r = findDuplicates(events, dup).filter((x) => x.status === "warning");
      expect(r.map((x) => x.eventId)).toEqual(gained.map((e) => e.id));
      expect(r[0].relatedEventIds).toEqual([gained[1].id]);
      expect(r[1].relatedEventIds).toEqual([gained[0].id]);
    }
    const gap = (e: NormalizedEvent[]) => {
      const g = e.filter((x) => x.eventName === "appstate" && raw(x, "state") === "focus gained");
      return (g[1].timestamps.deviceEpochMs as number) - (g[0].timestamps.deviceEpochMs as number);
    };
    expect([gap(M1), gap(M0)]).toEqual([13, 956]);
    // A shorter window separates the M0 pair: the heuristic depends on its settings.
    expect(findDuplicates(M0, { ...dup, windowMs: 500 }).every((x) => x.status === "pass")).toBe(true);
  });

  test("real appstate events with `state` ignored: all four within 21 ms match", () => {
    const states = M1.filter((e) => e.eventName === "appstate");
    const r = findDuplicates(M1, { ...dup, ignoreParameters: ["state"] });
    const warn = r.filter((x) => x.status === "warning");
    expect(warn.map((x) => x.eventId)).toEqual(states.map((e) => e.id));
    expect(warn[0].relatedEventIds).toEqual(states.slice(1).map((e) => e.id));
    expect(warn[0]).toMatchObject({ check: "duplicate", heuristic: true, rulePath: "duplicates", target: { kind: "event" } });
    expect(warn[0].message).toMatch(/^possible duplicate \(heuristic\)/);
    expect(warn[0].message).toContain("does not prove a duplicate");
  });

  // DERIVED: a real event logged again by the test, 20 ms later, with a new id.
  const sv = first(M1, "screen_view", "app");
  const again = (dtMs: number, id = "evt_derived_copy"): NormalizedEvent => ({
    ...sv,
    id,
    timestamps: { ...sv.timestamps, deviceEpochMs: (sv.timestamps.deviceEpochMs as number) + dtMs },
  });

  test("DERIVED exact copy within the window: both events warn and name each other", () => {
    const r = findDuplicates([sv, again(20)], dup);
    expect(r.map((x) => [x.eventId, x.status, x.relatedEventIds])).toEqual([
      [sv.id, "warning", ["evt_derived_copy"]],
      ["evt_derived_copy", "warning", [sv.id]],
    ]);
  });

  test("DERIVED copy outside the window, or with windowMs 0 and 1 ms apart: no match", () => {
    expect(findDuplicates([sv, again(1001)], dup).every((x) => x.status === "pass")).toBe(true);
    expect(findDuplicates([sv, again(1000)], dup).every((x) => x.status === "warning")).toBe(true);
    expect(findDuplicates([sv, again(1)], { ...dup, windowMs: 0 }).every((x) => x.status === "pass")).toBe(true);
  });

  test("DERIVED: chains A~B~C put all three together", () => {
    const r = findDuplicates([sv, again(800, "evt_b2"), again(1600, "evt_b3")], dup);
    expect(r.every((x) => x.status === "warning")).toBe(true);
    expect(r[0].relatedEventIds).toEqual(["evt_b2", "evt_b3"]);
  });

  test("DERIVED: another session, another name or a changed value is not a match", () => {
    expect(findDuplicates([sv, { ...again(20), sessionId: "ses_other" }], dup).every((x) => x.status === "pass")).toBe(true);
    expect(findDuplicates([sv, { ...again(20), eventName: "screen_view2" }], dup).every((x) => x.status === "pass")).toBe(true);
    const changed = again(20);
    changed.parameters = changed.parameters.map((p, i) => (i === 0 ? { ...p, rawValue: `${p.rawValue}x` } : p));
    expect(findDuplicates([sv, changed], dup).every((x) => x.status === "pass")).toBe(true);
  });

  test("parameter order does not matter (Android logs Bundle hash order)", () => {
    const reordered = { ...again(20), parameters: [...sv.parameters].reverse() };
    expect(duplicateSignature(reordered, [])).toBe(duplicateSignature(sv, []));
    expect(findDuplicates([sv, reordered], dup).every((x) => x.status === "warning")).toBe(true);
  });

  test("no device time: not checkable", () => {
    const e = { ...sv, timestamps: { ...sv.timestamps, deviceEpochMs: null } };
    expect(findDuplicates([e], dup)[0]).toMatchObject({ status: "not_checkable", heuristic: true });
  });

  test("disabled: no results", () => {
    expect(findDuplicates(M1, { ...dup, enabled: false })).toEqual([]);
  });
});

describe("whole session", () => {
  const rs = rules({
    eventNameConvention: { enabled: true, preset: "snake_case" },
    events: [
      { eventName: "screen_view", parameters: [{ name: "ga_screen", required: true }, { name: "engagement_time_msec", type: "integer", textFormat: "integer_text" }] },
      { eventName: "appstate", parameters: [{ name: "state", allowedValues: ["resumed", "focus gained"] }] },
    ],
  });

  test("deterministic: same input, same results in the same order, unique ids", () => {
    const a = evaluateEvents(M1, rs);
    const b = evaluateEvents(M1, rs);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    expect(new Set(a.map((r) => r.id)).size).toBe(a.length);
  });

  test("results follow event order; per event: name, parameter checks, then the duplicate heuristic", () => {
    const r = evaluateEvents(M1, rs);
    const order = [...groupByEvent(r).keys()];
    expect(order).toEqual(M1.map((e) => e.id));
    const svResults = groupByEvent(r).get(first(M1, "screen_view", "app").id) ?? [];
    expect(svResults.map((x) => x.check)).toEqual(["event_name", "required", "type", "text_format", "duplicate"]);
  });

  test("real findings: the SDK's own screen_view has no ga_screen; `focus lost` is not allowed; the focus-gained pair warns", () => {
    const r = evaluateEvents(M1, rs).filter((x) => x.status === "fail" || x.status === "warning");
    const auto = first(M1, "screen_view", "auto");
    const states = M1.filter((e) => e.eventName === "appstate");
    expect(r.map((x) => [x.eventId, x.check, x.status])).toEqual([
      [auto.id, "required", "fail"],
      [states[1].id, "duplicate", "warning"],
      [states[2].id, "allowed_values", "fail"],
      [states[3].id, "duplicate", "warning"],
    ]);
  });

  test("summary counts: fails, heuristic warnings and not-checkable kept apart", () => {
    const r = evaluateEvents(M1, rs);
    const s = summarize(r, M1.length);
    expect(s).toMatchObject({ events: 22, fail: 2, warning: 2, eventsWithFindings: 4 });
    expect(s.not_checkable).toBe(only(r, "type").length);
    expect(s.pass + s.fail + s.warning + s.not_checkable).toBe(r.length);
  });
});
