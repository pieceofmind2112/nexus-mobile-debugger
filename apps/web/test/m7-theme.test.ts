/**
 * Milestone 7: the light/dark theme preference. Light by default; kept in
 * `nexus-mobile.prefs.v1` with the other UI preferences; a bad stored value falls back
 * to light.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadPrefs, savePrefs } from "../src/lib/prefs.ts";
import { applyTheme, createThemeStore, DEFAULT_THEME, DEFAULT_WIN98_SCHEME, fixedSurfaceTheme, parseTheme, parseWin98Scheme, WIN98_SCHEMES } from "../src/lib/theme.ts";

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

  test("applies the theme and the scheme to the root element; the store follows changes", () => {
    const root = { dataset: {} as DOMStringMap };
    const store = createThemeStore({ theme: parseTheme("dark"), win98Scheme: DEFAULT_WIN98_SCHEME });
    applyTheme(root, store.get());
    expect(root.dataset).toEqual({ theme: "dark", win98Scheme: "standard" });
    const seen: string[] = [];
    store.subscribe(() => {
      applyTheme(root, store.get());
      seen.push(`${store.get().theme}/${store.get().win98Scheme}`);
    });
    store.set((c) => ({ ...c, theme: "win98" }));
    store.set((c) => ({ ...c, win98Scheme: "blackred" }));
    store.set((c) => ({ ...c, theme: "light" }));
    expect(seen).toEqual(["win98/standard", "win98/blackred", "light/blackred"]);
    expect(root.dataset).toEqual({ theme: "light", win98Scheme: "blackred" });
  });
});

describe("Windows 98 theme preference", () => {
  let storage: ReturnType<typeof memoryStorage>;
  beforeEach(() => {
    storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  test("win98 is a known theme; the scheme defaults to standard", () => {
    expect(parseTheme("win98")).toBe("win98");
    expect(loadPrefs()).toMatchObject({ theme: "light", win98Scheme: "standard" });
  });

  test("the scheme persists with the theme and the other preferences", () => {
    savePrefs({ packageName: "com.example.app", theme: "win98", win98Scheme: "eggplant" });
    expect(JSON.parse(storage.raw.get("nexus-mobile.prefs.v1")!)).toEqual({ packageName: "com.example.app", theme: "win98", win98Scheme: "eggplant" });
    expect(loadPrefs()).toMatchObject({ packageName: "com.example.app", theme: "win98", win98Scheme: "eggplant" });
  });

  test("every scheme parses; a bad stored scheme falls back to standard without losing the theme", () => {
    for (const s of WIN98_SCHEMES) expect(parseWin98Scheme(s)).toBe(s);
    for (const bad of ["Eggplant", "plum", 1, null, ["rose"], { rose: true }]) {
      storage.setItem("nexus-mobile.prefs.v1", JSON.stringify({ theme: "win98", win98Scheme: bad }));
      expect(loadPrefs()).toMatchObject({ theme: "win98", win98Scheme: "standard" });
    }
  });

  test("the masthead and the hero card are dark in light and dark, and follow the page under Windows 98", () => {
    expect(fixedSurfaceTheme("light")).toBe("dark");
    expect(fixedSurfaceTheme("dark")).toBe("dark");
    expect(fixedSurfaceTheme("win98")).toBeUndefined();
  });
});
