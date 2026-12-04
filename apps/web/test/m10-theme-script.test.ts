/**
 * Milestone 10: the inline script in index.html that applies a saved dark
 * theme before the first paint. The test runs the script text taken from
 * index.html itself (the same bytes the agent hashes into the CSP) against a
 * fake `localStorage` and `document`.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { PREFS_KEY } from "../src/lib/storage-keys.ts";
import { parseTheme } from "../src/lib/theme.ts";

const INDEX = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");
const inline = [...INDEX.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)].filter((m) => !/\bsrc\s*=/i.test(m[1])).map((m) => m[2]);

interface Run {
  theme: string | undefined;
  /** Every property of <html> touched (other than dataset.theme). */
  rootWrites: string[];
  datasetKeys: string[];
  reads: string[];
  storageWrites: number;
  threw: unknown;
}

/** Runs the script with `stored` as the value under PREFS_KEY (null: missing), or with no usable storage. */
function run(storage: { stored: string | null } | "throws" | "absent"): Run {
  const reads: string[] = [];
  let storageWrites = 0;
  const dataset: Record<string, string> = {};
  const rootWrites: string[] = [];
  const documentElement = new Proxy({ dataset }, { set: (t, k) => (rootWrites.push(String(k)), true) });
  const document = new Proxy({ documentElement }, { set: (t, k) => (rootWrites.push(`document.${String(k)}`), true) });
  const localStorage =
    storage === "absent"
      ? undefined
      : {
          getItem: (k: string) => {
            reads.push(k);
            if (storage === "throws") throw new Error("SecurityError: storage disabled");
            return k === PREFS_KEY ? storage.stored : null;
          },
          setItem: () => void storageWrites++,
          removeItem: () => void storageWrites++,
          clear: () => void storageWrites++,
        };
  let threw: unknown = null;
  try {
    new Function("localStorage", "document", inline[0])(localStorage, document);
  } catch (e) {
    threw = e;
  }
  return { theme: dataset.theme, rootWrites, datasetKeys: Object.keys(dataset), reads, storageWrites, threw };
}

const prefs = (v: unknown) => ({ stored: JSON.stringify(v) });

describe("theme script in index.html", () => {
  test("there is exactly one inline script, in <head>, before any stylesheet or module script", () => {
    expect(inline).toHaveLength(1);
    const head = INDEX.slice(0, INDEX.indexOf("</head>"));
    expect(head).toContain(inline[0]);
    // The source page has the module entry; Vite adds the stylesheet link after <title> in the build.
    expect(INDEX.indexOf(inline[0])).toBeLessThan(INDEX.indexOf('type="module"'));
    expect(INDEX.indexOf(inline[0])).toBeLessThan(INDEX.indexOf("<title>"));
    // It leaves the token placeholder alone (the agent and the Vite plugin fill it).
    expect(inline[0]).not.toMatch(/meta|token/i);
  });

  test("dark: sets <html data-theme=dark>", () => {
    expect(run(prefs({ theme: "dark", packageName: "com.example" }))).toMatchObject({ theme: "dark", threw: null });
  });

  test("light, missing key, missing theme: nothing set (the CSS default is light)", () => {
    for (const s of [prefs({ theme: "light" }), { stored: null }, prefs({}), prefs({ packageName: "x" })]) {
      expect(run(s)).toMatchObject({ theme: undefined, datasetKeys: [], threw: null });
    }
  });

  test("bad JSON or a non-object: nothing set, no error escapes", () => {
    for (const stored of ["{", "not json", "null", "42", '"dark"', "[]", '["dark"]']) {
      expect(run({ stored })).toMatchObject({ theme: undefined, threw: null });
    }
  });

  test("an unknown theme is not applied: only exactly \"dark\"", () => {
    for (const theme of ["Dark", "DARK", " dark", "dark ", "midnight", 1, true, null, ["dark"], { dark: true }]) {
      expect(run(prefs({ theme }))).toMatchObject({ theme: undefined, threw: null });
    }
  });

  test("no storage (throws or absent): stays light, no error escapes", () => {
    expect(run("throws")).toMatchObject({ theme: undefined, threw: null });
    expect(run("absent")).toMatchObject({ theme: undefined, threw: null });
  });

  test("reads only nexus-mobile.prefs.v1, writes nothing, touches nothing but data-theme", () => {
    for (const s of [prefs({ theme: "dark" }), prefs({ theme: "light" }), { stored: "{" }]) {
      const r = run(s);
      expect(r.reads).toEqual([PREFS_KEY]);
      expect(r.storageWrites).toBe(0);
      expect(r.rootWrites).toEqual([]);
      expect(r.datasetKeys.filter((k) => k !== "theme")).toEqual([]);
    }
  });

  test("agrees with main.tsx: the script applies dark exactly when parseTheme reads dark", () => {
    for (const theme of ["dark", "light", "Dark", undefined, 0, "x"]) {
      expect(run(prefs({ theme })).theme === "dark").toBe(parseTheme(theme) === "dark");
    }
  });
});
