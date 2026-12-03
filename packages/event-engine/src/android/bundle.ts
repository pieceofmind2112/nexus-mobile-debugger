/**
 * Parsing of the `params=Bundle[{k=v, k2=v2}]` text printed by the Google Play
 * services measurement service. This is Bundle.toString(): values are not
 * quoted, escaped or typed.
 */

export type ParsedValueType = "string" | "integer" | "number" | "unknown";

export interface ParsedParam {
  /** Display name as logged, e.g. `ga_screen`. */
  name: string;
  /** Internal short name when logged, e.g. `_sn`. */
  shortName?: string;
  /** Exact text from the log. Never coerced. */
  raw: string;
  type: ParsedValueType;
  /** Present only for typed sources (batch dump). */
  value?: string | number;
}

/** `screen_view(_vs)` -> { name: "screen_view", shortName: "_vs" } */
export function splitLoggedName(s: string): { name: string; shortName?: string } {
  const m = /^(.*)\((_[A-Za-z0-9]+)\)$/.exec(s);
  return m ? { name: m[1], shortName: m[2] } : { name: s };
}

// A parameter key as Firebase prints it: name, optionally followed by (_short).
const KEY_AT_START = /^([A-Za-z][A-Za-z0-9_]*(?:\(_[A-Za-z0-9]+\))?)=/;

/**
 * Splits the inside of `Bundle[{ … }]` into key/value pairs.
 *
 * A value containing ", " is indistinguishable from a separator, so we only
 * split on ", " followed by something that looks like `key=` outside brackets,
 * and flag values that still contain ", ".
 *
 * Nested values (`Bundle[…]`, `[…]`) are kept raw with a warning: no real
 * capture of ecommerce `items` exists yet, so their format is unproven.
 */
export function parseBundleBody(body: string): { params: ParsedParam[]; warnings: string[] } {
  const params: ParsedParam[] = [];
  const warnings: string[] = [];
  if (body.trim() === "") return { params, warnings };

  const segments: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === "[" || c === "{") depth++;
    else if (c === "]" || c === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === "," && body[i + 1] === " " && KEY_AT_START.test(body.slice(i + 2))) {
      segments.push(body.slice(start, i));
      start = i + 2;
    }
  }
  segments.push(body.slice(start));

  for (const seg of segments) {
    const m = KEY_AT_START.exec(seg);
    if (!m) {
      warnings.push(`unparseable parameter segment: ${JSON.stringify(seg)}`);
      continue;
    }
    const { name, shortName } = splitLoggedName(m[1]);
    const raw = seg.slice(m[0].length);
    if (raw.includes(", ")) warnings.push(`value of "${name}" contains ", " — separator is ambiguous in this log format`);
    if (/^\[L[\w.$]+;@[0-9a-f]+$/.test(raw)) warnings.push(`value of "${name}" is a Java array identity string; contents not logged`);
    if (raw.startsWith("Bundle[") || raw.startsWith("[")) {
      warnings.push(`value of "${name}" is nested; nested values (e.g. ecommerce items) are kept raw until a real fixture is captured`);
    }
    params.push({ name, shortName, raw, type: "unknown" });
  }
  return { params, warnings };
}
