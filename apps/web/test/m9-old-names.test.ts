/**
 * Milestone 9 in the UI: only the nexus-mobile.* localStorage keys are read
 * and written (an old Milestone 7 key is ignored and left where it is), only
 * nexus-mobile.* rule files and session exports load, and only the
 * nexus-mobile meta tag gives the token. Old names are built from parts so the
 * leftover scan never matches a test.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defaultRuleSet } from "@nexus-mobile/event-engine/protocol";
import { loadWidth, saveWidth } from "../src/components/SplitView.tsx";
import { rulesFileName, rulesFromFile } from "../src/features/qa/model.ts";
import { loadPrefs, savePrefs } from "../src/lib/prefs.ts";
import { LAYOUT_KEY, PREFS_KEY } from "../src/lib/storage-keys.ts";
import { fetchAgentToken } from "../src/lib/token.ts";

const OLD = ["ga4", "md"].join("");
const OLD_PREFS = `${OLD}.prefs.v1`;
const OLD_LAYOUT = `${OLD}.layout.v1`;

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  };
}

describe("localStorage keys", () => {
  let storage: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  test("the keys", () => {
    expect([PREFS_KEY, LAYOUT_KEY]).toEqual(["nexus-mobile.prefs.v1", "nexus-mobile.layout.v1"]);
  });

  test("prefs: an old key alone is ignored (defaults) and left in place, unchanged", () => {
    const old = JSON.stringify({ packageName: "com.old.app", deviceId: "R5CR206FTHB", theme: "dark" });
    storage.setItem(OLD_PREFS, old);
    expect(loadPrefs()).toEqual({ packageName: undefined, deviceId: null, recentPackages: [], packageByDevice: {}, theme: "light", win98Scheme: "standard" });
    expect(storage.raw.get(OLD_PREFS)).toBe(old);
    expect(storage.raw.has(PREFS_KEY)).toBe(false);
  });

  test("prefs: the new key is read and written; an old key next to it is not touched", () => {
    storage.setItem(PREFS_KEY, JSON.stringify({ packageName: "com.new.app", theme: "dark" }));
    storage.setItem(OLD_PREFS, JSON.stringify({ packageName: "com.old.app", theme: "light" }));
    expect(loadPrefs()).toMatchObject({ packageName: "com.new.app", theme: "dark" });
    savePrefs({ ...loadPrefs(), theme: "light" });
    expect(JSON.parse(storage.raw.get(PREFS_KEY)!)).toMatchObject({ packageName: "com.new.app", theme: "light" });
    expect(JSON.parse(storage.raw.get(OLD_PREFS)!)).toEqual({ packageName: "com.old.app", theme: "light" });
    expect([...storage.raw.keys()].sort()).toEqual([OLD_PREFS, PREFS_KEY].sort());
  });

  test("layout: an old key alone gives the default width and stays as it was; saves go to the new key", () => {
    storage.setItem(OLD_LAYOUT, JSON.stringify({ live: 512 }));
    expect(loadWidth("live")).toBe(440);
    saveWidth("live", 600.4);
    expect(storage.raw.get(LAYOUT_KEY)).toBe('{"live":600}');
    expect(loadWidth("live")).toBe(600);
    expect(storage.raw.get(OLD_LAYOUT)).toBe('{"live":512}');
  });

  test("no storage at all: nothing throws", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(loadPrefs().theme).toBe("light");
    expect(loadWidth("live")).toBe(440);
    expect(() => saveWidth("live", 500)).not.toThrow();
  });
});

describe("rule files and downloads", () => {
  const rules = defaultRuleSet("com.example.app");

  test("a nexus-mobile.rules file loads; a Milestone 7 rules file is refused", () => {
    expect(rulesFromFile(JSON.stringify(rules))).toMatchObject({ ok: true, source: "a rules file", ruleSet: { format: "nexus-mobile.rules" } });
    expect(rulesFromFile(JSON.stringify({ ...rules, format: `${OLD}.rules` }))).toMatchObject({ ok: false, issues: [expect.stringContaining("expected a nexus-mobile.rules file or a session export")] });
  });

  test("the rules inside a nexus-mobile.session export load; a Milestone 7 export, or old rules inside a new one, do not", () => {
    const session = (format: string, ruleFormat: string) => JSON.stringify({ format, formatVersion: 2, qa: { computedAt: "2026-12-03T18:00:00.000Z", ruleSet: { ...rules, format: ruleFormat } } });
    expect(rulesFromFile(session("nexus-mobile.session", "nexus-mobile.rules"))).toMatchObject({ ok: true, ruleSet: { format: "nexus-mobile.rules" } });
    expect(rulesFromFile(session(`${OLD}.session`, `${OLD}.rules`))).toMatchObject({ ok: false });
    expect(rulesFromFile(session("nexus-mobile.session", `${OLD}.rules`))).toMatchObject({ ok: false });
    for (const format of ["nexus-mobile.event", `${OLD}.event`]) expect(rulesFromFile(JSON.stringify({ format }))).toMatchObject({ ok: false });
  });

  test("the rules download is named nexus-mobile-rules-…", () => {
    expect(rulesFileName("com.example.app")).toBe("nexus-mobile-rules-com.example.app.json");
  });
});

describe("agent token", () => {
  test("only the nexus-mobile meta tag gives the token", async () => {
    const page = (html: string) => (async () => ({ ok: true, text: async () => html })) as unknown as typeof fetch;
    expect(await fetchAgentToken(page('<meta name="nexus-mobile-agent-token" content="new_1" />'))).toBe("new_1");
    expect(await fetchAgentToken(page(`<meta name="${OLD}-agent-token" content="abc_DEF-123" />`))).toBeNull();
  });
});
