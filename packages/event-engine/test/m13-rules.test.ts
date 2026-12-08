/** Rules format version 2 (Milestone 13): the `comparison` section, and version 1 still read. */
import { describe, expect, test } from "vitest";
import { checkRuleSet, comparisonVolatile, defaultRuleSet, RULES_FORMAT_VERSION, RuleSetSchema, SessionQaSchema, upgradeRuleSet } from "../src/index.ts";

const PKG = "com.tactic.cfaplaypilot";
const v1 = () => ({ ...defaultRuleSet(PKG), formatVersion: 1 });

describe("rules format version 2", () => {
  test("defaults are version 2 with no comparison section", () => {
    expect(RULES_FORMAT_VERSION).toBe(2);
    expect(defaultRuleSet(PKG)).not.toHaveProperty("comparison");
    expect(comparisonVolatile(defaultRuleSet(PKG))).toEqual([]);
  });

  test("a version 1 file is read as version 2; nothing else changes", () => {
    const c = checkRuleSet(v1());
    expect(c).toEqual({ ok: true, value: defaultRuleSet(PKG) });
    expect(RuleSetSchema.parse(v1())).toEqual(defaultRuleSet(PKG));
    expect(upgradeRuleSet(v1())).toEqual(defaultRuleSet(PKG));
    expect(upgradeRuleSet("x")).toBe("x");
  });

  test("the comparison section: names or short names, unique, at most 100", () => {
    const ok = checkRuleSet({ ...defaultRuleSet(PKG), comparison: { volatileParameters: ["session_id", "time", "_sn"] } });
    expect(ok.ok && comparisonVolatile(ok.value)).toEqual(["session_id", "time", "_sn"]);
    expect(checkRuleSet({ ...defaultRuleSet(PKG), comparison: {} }).ok).toBe(true);
  });

  test.each([
    ["an unknown key", { volatileParameters: [], ignore: ["x"] }],
    ["a duplicate", { volatileParameters: ["time", "time"] }],
    ["an empty name", { volatileParameters: [""] }],
    ["too many", { volatileParameters: Array.from({ length: 101 }, (_, i) => `p${i}`) }],
    ["not a list", { volatileParameters: "time" }],
  ])("the comparison section refuses %s", (_label, comparison) => {
    expect(checkRuleSet({ ...defaultRuleSet(PKG), comparison })).toMatchObject({ ok: false, code: "invalid_rules" });
  });

  test("version 1 with a comparison section is refused: it needs version 2", () => {
    expect(checkRuleSet({ ...v1(), comparison: { volatileParameters: ["time"] } })).toEqual({ ok: false, code: "invalid_rules", issues: ["comparison: needs formatVersion 2"] });
  });

  test("a frozen QA from Milestone 12 (rules version 1) still validates", () => {
    const qa = {
      engineVersion: "1.0.0",
      rulesFormatVersion: 1,
      computedAt: "2026-12-08T18:40:00.000Z",
      ruleSet: v1(),
      ruleSetRevision: null,
      summary: { events: 3, eventsWithFindings: 0, pass: 0, fail: 0, warning: 0, not_checkable: 0 },
      findings: [],
    };
    const parsed = SessionQaSchema.safeParse(qa);
    expect(parsed.success).toBe(true);
    expect(SessionQaSchema.safeParse({ ...qa, rulesFormatVersion: 3 }).success).toBe(false);
  });
});
