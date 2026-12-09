/**
 * The Windows 98 theme's palette (src/styles/index.css): every text token on
 * the surfaces it is used on passes WCAG AA (4.5:1) in each Appearance
 * scheme, and every scheme has its block. The test reads the stylesheet
 * itself and resolves var() and color-mix() the way the browser does for
 * these simple cases.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { WIN98_SCHEMES } from "../src/lib/theme.ts";

const CSS = readFileSync(fileURLToPath(new URL("../src/styles/index.css", import.meta.url)), "utf8");

/** Custom properties declared in the last rule whose selector list ends with `sel`. */
function block(sel: string): Record<string, string> {
  const re = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\s*\\{", "g");
  const m = [...CSS.matchAll(re)].at(-1);
  if (!m) throw new Error(`no rule for ${sel}`);
  const body = CSS.slice(m.index + m[0].length, CSS.indexOf("}", m.index));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((x) => [x[1], x[2].trim()]));
}

const rgb = (h: string) => {
  let x = h.replace("#", "");
  if (x.length === 3) x = [...x].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(x)) throw new Error(`not a hex colour: ${h}`);
  return [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16));
};
const hex = (c: number[]) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

function resolve(map: Record<string, string>, v: string | undefined): string {
  if (v === undefined) throw new Error("undefined token");
  let m: RegExpMatchArray | null;
  if ((m = v.match(/^var\((--[\w-]+)\)$/))) return resolve(map, map[m[1]]);
  if ((m = v.match(/^color-mix\(in srgb, (.+) (\d+)%, (.+)\)$/))) {
    const a = rgb(resolve(map, m[1]));
    const b = rgb(resolve(map, m[3]));
    const p = Number(m[2]) / 100;
    return hex(a.map((x, i) => x * p + b[i] * (1 - p)));
  }
  return v;
}

const lum = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};

const ROOT = { ...block(':root,\n[data-theme="light"]'), ...block("/* Fixed dark surfaces, the same in light and dark. */\n:root") };
const BASE = block('[data-theme="win98"]');
const palette = (scheme: string) => ({ ...ROOT, ...BASE, ...(scheme === "standard" ? {} : block(`[data-theme="win98"][data-win98-scheme="${scheme}"]`)) });

const TEXT = ["ink", "sub", "muted", "accent-ink", "error", "warn", "ok", "info", "slate"];
const SURFACES = ["surface", "soft", "control", "hover", "selected", "accent-soft"];
const PAIRS: [string, string][] = [
  ...SURFACES.flatMap((bg) => TEXT.map((t): [string, string] => [`--nx-${t}`, `--nx-${bg}`])),
  ...["error", "warn", "ok", "info", "slate"].map((s): [string, string] => [`--nx-${s}`, `--nx-${s}-soft`]),
  ["--nx-on-accent", "--nx-accent"],
  ["--nx-mast-ink", "--w98-c1"],
  ["--nx-mast-chip-ink", "--nx-mast-chip"],
  ["--w98-desktop-ink", "--w98-desktop"],
  ...["hero-ink", "hero-sub", "hero-muted"].map((t): [string, string] => [`--nx-${t}`, "--w98-face"]),
  ...["code-ink", "code-dim", "code-key", "code-str", "code-num", "code-lit", "code-error", "code-warn"].map((t): [string, string] => [`--nx-${t}`, "--nx-code-bg"]),
];

describe("Windows 98 palette", () => {
  test("every non-standard scheme has a rule; Black & Red repaints the chrome", () => {
    for (const s of WIN98_SCHEMES.filter((x) => x !== "standard")) expect(block(`[data-theme="win98"][data-win98-scheme="${s}"]`)["--w98-c1"]).toBeTruthy();
    expect(resolve(palette("blackred"), "var(--nx-ink)")).toBe("#ffffff");
    expect(resolve(palette("blackred"), "var(--nx-surface)")).toBe("#1c1c1c");
  });

  test.each([...WIN98_SCHEMES])("%s: text tokens pass WCAG AA on their surfaces", (scheme) => {
    const map = palette(scheme);
    const fails = PAIRS.map(([t, bg]) => ({ t, bg, r: ratio(resolve(map, map[t]), resolve(map, map[bg])) }))
      .filter((x) => x.r < 4.5)
      .map((x) => `${x.t} on ${x.bg}: ${x.r.toFixed(2)}`);
    expect(fails).toEqual([]);
  });
});
