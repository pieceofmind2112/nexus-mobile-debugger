/**
 * Milestone 8 in the UI: the localStorage keys move from ga4md.* to
 * nexus-mobile.* on first read (legacy-ga4md shim, remove in M9), rule files
 * of either id load, downloads use the new names, and a page cached across the
 * upgrade still finds its token.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { defaultRuleSet } from "@nexus-mobile/event-engine/protocol";
import { rulesFileName, rulesFromFile } from "../src/features/qa/model.ts";
import { loadPrefs, savePrefs } from "../src/lib/prefs.ts";
import { adoptLegacyKey, LAYOUT_KEY, LEGACY_LAYOUT_KEY, LEGACY_PREFS_KEY, PREFS_KEY } from "../src/lib/storage-keys.ts";
import { fetchAgentToken } from "../src/lib/token.ts";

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
    expect([PREFS_KEY, LAYOUT_KEY, LEGACY_PREFS_KEY, LEGACY_LAYOUT_KEY]).toEqual(["nexus-mobile.prefs.v1", "nexus-mobile.layout.v1", "ga4md.prefs.v1", "ga4md.layout.v1"]);
  });

  test("prefs: the theme and package survive the upgrade; the old key is removed; saves go to the new key only", () => {
    storage.setItem("ga4md.prefs.v1", JSON.stringify({ packageName: "com.example.app", deviceId: "R5CR206FTHB", recentPackages: ["com.example.app"], theme: "dark" }));
    expect(loadPrefs()).toEqual({ packageName: "com.example.app", deviceId: "R5CR206FTHB", recentPackages: ["com.example.app"], theme: "dark" });
    expect(storage.raw.has("ga4md.prefs.v1")).toBe(false);
    expect(JSON.parse(storage.raw.get("nexus-mobile.prefs.v1")!)).toMatchObject({ packageName: "com.example.app", theme: "dark" });
    savePrefs({ ...loadPrefs(), theme: "light" });
    expect([...storage.raw.keys()]).toEqual(["nexus-mobile.prefs.v1"]);
  });

  test("prefs: when the new key exists, the old one is left as it is and not read", () => {
    storage.setItem("nexus-mobile.prefs.v1", JSON.stringify({ packageName: "com.new.app", theme: "light" }));
    storage.setItem("ga4md.prefs.v1", JSON.stringify({ packageName: "com.old.app", theme: "dark" }));
    expect(loadPrefs()).toMatchObject({ packageName: "com.new.app", theme: "light" });
    expect(storage.raw.has("ga4md.prefs.v1")).toBe(true);
  });

  test("prefs: a bad old value is moved but ignored, as before", () => {
    storage.setItem("ga4md.prefs.v1", "{not json");
    expect(loadPrefs().theme).toBe("light");
    expect(storage.raw.has("ga4md.prefs.v1")).toBe(false);
    storage.raw.clear();
    storage.setItem("ga4md.prefs.v1", JSON.stringify({ theme: "blue", packageName: 7 }));
    expect(loadPrefs()).toMatchObject({ theme: "light", packageName: undefined });
  });

  test("layout: the split widths move to the new key the same way", () => {
    storage.setItem("ga4md.layout.v1", JSON.stringify({ live: 512 }));
    adoptLegacyKey(LAYOUT_KEY, LEGACY_LAYOUT_KEY);
    expect(storage.raw.get("nexus-mobile.layout.v1")).toBe('{"live":512}');
    expect(storage.raw.has("ga4md.layout.v1")).toBe(false);
  });

  test("no storage at all: nothing throws", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => adoptLegacyKey(PREFS_KEY, LEGACY_PREFS_KEY)).not.toThrow();
    expect(loadPrefs().theme).toBe("light");
  });
});

describe("rule files and downloads", () => {
  const rules = defaultRuleSet("com.example.app");

  test("a rules file of either id loads, as the new id", () => {
    for (const format of ["nexus-mobile.rules", "ga4md.rules"]) {
      const r = rulesFromFile(JSON.stringify({ ...rules, format }));
      expect(r).toMatchObject({ ok: true, source: "a rules file", ruleSet: { format: "nexus-mobile.rules" } });
    }
  });

  test("the rules inside a session export of either id load", () => {
    for (const format of ["nexus-mobile.session", "ga4md.session"]) {
      const session = { format, formatVersion: 2, qa: { computedAt: "2026-12-03T18:00:00.000Z", ruleSet: { ...rules, format: "ga4md.rules" } } };
      expect(rulesFromFile(JSON.stringify(session))).toMatchObject({ ok: true, ruleSet: { format: "nexus-mobile.rules" } });
    }
    for (const format of ["nexus-mobile.event", "ga4md.event"]) expect(rulesFromFile(JSON.stringify({ format }))).toMatchObject({ ok: false });
  });

  test("the rules download is named nexus-mobile-rules-…", () => {
    expect(rulesFileName("com.example.app")).toBe("nexus-mobile-rules-com.example.app.json");
  });
});

describe("agent token", () => {
  test("a page cached across the upgrade (old meta name) still gives its token", async () => {
    const page = (html: string) => (async () => ({ ok: true, text: async () => html })) as unknown as typeof fetch;
    expect(await fetchAgentToken(page('<meta name="ga4md-agent-token" content="abc_DEF-123" />'))).toBe("abc_DEF-123");
    expect(await fetchAgentToken(page('<meta name="nexus-mobile-agent-token" content="new_1" />'))).toBe("new_1");
  });
});
