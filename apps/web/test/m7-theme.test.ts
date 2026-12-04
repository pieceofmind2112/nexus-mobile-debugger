/**
 * Milestone 7: the light/dark theme preference. Light by default; kept in
 * `nexus-mobile.prefs.v1` with the other UI preferences; a bad stored value falls back
 * to light.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadPrefs, savePrefs } from "../src/lib/prefs.ts";
import { applyTheme, createThemeStore, DEFAULT_THEME, otherTheme, parseTheme } from "../src/lib/theme.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    raw: m,
  };
}

describe("theme preference", () => {
  let storage: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  test("defaults to light: nothing stored, empty prefs, or no storage at all", () => {
    expect(DEFAULT_THEME).toBe("light");
    expect(loadPrefs().theme).toBe("light");
    storage.setItem("nexus-mobile.prefs.v1", JSON.stringify({ packageName: "com.example.app" }));
    expect(loadPrefs()).toMatchObject({ packageName: "com.example.app", theme: "light" });
    vi.stubGlobal("localStorage", undefined);
    expect(loadPrefs().theme).toBe("light");
  });

  test("persists with the other preferences and reads back", () => {
    savePrefs({ packageName: "com.example.app", deviceId: "R5CR206FTHB", recentPackages: ["com.example.app"], theme: "dark" });
    expect(JSON.parse(storage.raw.get("nexus-mobile.prefs.v1")!)).toEqual({
      packageName: "com.example.app", deviceId: "R5CR206FTHB", recentPackages: ["com.example.app"], theme: "dark",
    });
    expect(loadPrefs()).toMatchObject({ packageName: "com.example.app", deviceId: "R5CR206FTHB", theme: "dark" });
    savePrefs({ ...loadPrefs(), theme: "light" });
    expect(loadPrefs().theme).toBe("light");
  });

  test("a bad stored value falls back to light without losing the other preferences", () => {
    for (const bad of ["Dark", "blue", 1, null, true, { x: 1 }, ["dark"]]) {
      storage.setItem("nexus-mobile.prefs.v1", JSON.stringify({ packageName: "com.example.app", theme: bad }));
      expect(loadPrefs()).toMatchObject({ packageName: "com.example.app", theme: "light" });
    }
    storage.setItem("nexus-mobile.prefs.v1", "{not json");
    expect(loadPrefs().theme).toBe("light");
    storage.setItem("nexus-mobile.prefs.v1", "null");
    expect(loadPrefs().theme).toBe("light");
    expect(parseTheme(undefined)).toBe("light");
  });

  test("applies to the root element's data-theme; the store toggles", () => {
    const root = { dataset: {} as DOMStringMap };
    const store = createThemeStore(parseTheme("dark"));
    applyTheme(root, store.get());
    expect(root.dataset.theme).toBe("dark");
    const seen: string[] = [];
    store.subscribe(() => {
      applyTheme(root, store.get());
      seen.push(store.get());
    });
    store.set(otherTheme(store.get()));
    store.set(otherTheme(store.get()));
    expect(seen).toEqual(["light", "dark"]);
    expect(root.dataset.theme).toBe("dark");
  });
});
