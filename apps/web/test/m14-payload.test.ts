/**
 * Milestone 14: payload readability and the two-column Live page.
 *  - the raw event line's log prefix split (Android and iOS, real fixture lines);
 *  - the JSON view's wrap and fold model (presentation only: the text Copy JSON copies never changes);
 *  - the Payload layout default (side by side vs stacked from the width, per view) and the toggle;
 *  - the Needs attention tab (count, tone, the hero button opens it, no automatic switch);
 *  - the new UI preferences.
 * Lines marked SYNTHETIC are made up for an edge case; everything else is real device output.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import type { NormalizedEvent, QaResult } from "@nexus-mobile/event-engine/protocol";
import { annotateEventJson, foldAll, foldKey, foldRanges, lineIndent, paramFoldKey, protectedLines, visibleRows } from "../src/features/inspector/codeview.ts";
import { eventJson, eventNameRange, highlightRanges, logPrefixEnd, rawLineParts, rawLinesText } from "../src/features/inspector/model.ts";
import { defaultPayloadLayout, effectivePayloadLayout, PAYLOAD_SIDE_MIN_PX, prefAfterChoice, sideWidth } from "../src/features/inspector/payload-layout.ts";
import { INSPECTOR_PADDING_PX, TABLE_BESIDE_RAW_MIN_INSPECTOR } from "../src/features/inspector/table-layout.ts";
import { needsAttention } from "../src/features/live/model.ts";
import { attentionBadge, narrowTabStore, openNeedsAttention, stepSelection, streamTabStore } from "../src/features/live/tabs.ts";
import { DEFAULT_INSPECTOR_PREFS, loadInspectorPrefs, loadPrefs, parseInspectorPrefs, saveInspectorPrefs, savePrefs } from "../src/lib/prefs.ts";
import { PREFS_KEY } from "../src/lib/storage-keys.ts";
import { realEvents, realEvidence } from "./helpers.ts";
import { realIosEvents, realIosEvidence } from "./ios-helpers.ts";

const android = realEvents();
const ios = realIosEvents();
const r = (status: QaResult["status"], target: QaResult["target"], eventId = "e", check: QaResult["check"] = "required"): QaResult =>
  ({ id: `${eventId}-${status}-${JSON.stringify(target)}`, eventId, eventName: "x", check, status, heuristic: status === "warning", rulePath: "p", ruleLabel: "rule", target, message: `${status} msg` }) as QaResult;

describe("raw event line: log prefix split", () => {
  test("Android (threadtime): the prefix ends after the tag and `Logging event:`; the event name and parameters follow", () => {
    const e = android.find((x) => x.eventName === "screen_view")!;
    const line = realEvidence(e).find((l) => l.role === "event")!.rawText;
    const end = logPrefixEnd(line)!;
    expect(line.slice(0, end)).toMatch(/ V FA-SVC +: Logging event:$/);
    const { parts, prefixEnd } = rawLineParts(line, e, true);
    expect(prefixEnd).toBe(end);
    expect(parts.map((p) => p.text).join("")).toBe(line); // the text is never changed
    expect(parts[0]).toEqual({ text: line.slice(0, end), kind: "prefix", paramIndex: null });
    expect(parts.filter((p) => p.kind === "name").map((p) => p.text)).toEqual(["screen_view"]);
    // Every parameter is still paired with its normalized row.
    expect(new Set(parts.filter((p) => p.paramIndex !== null).map((p) => p.paramIndex))).toEqual(new Set(e.parameters.map((_, i) => i)));
  });

  test("Android (time format, real fixture line): `V/FA-SVC  ( 3712): Logging event:`", () => {
    const line = "12-03 11:15:49.192 V/FA-SVC  ( 3712): Logging event: origin=auto,name=session_start(_s),params=Bundle[{ga_event_origin(_o)=auto, ga_session_id(_sid)=1000000001}]";
    expect(line.slice(0, logPrefixEnd(line)!)).toBe("12-03 11:15:49.192 V/FA-SVC  ( 3712): Logging event:");
    expect(eventNameRange(line, "session_start", logPrefixEnd(line)!)).toEqual({ start: line.indexOf("session_start"), end: line.indexOf("session_start") + 13 });
  });

  test("iOS: the prefix runs up to and including `Logging event: origin, name, params:`; only the record's first line has one", () => {
    const e = ios.find((x) => x.eventName === "screen_view")!;
    const ev = realIosEvidence(e).filter((l) => l.role === "event");
    const first = ev[0].rawText;
    expect(first.slice(0, logPrefixEnd(first)!)).toMatch(/\[I-ACS023051\] Logging event: origin, name, params:$/);
    const { parts } = rawLineParts(first, e, true);
    expect(parts.map((p) => p.text).join("")).toBe(first);
    expect(parts.find((p) => p.kind === "name")?.text).toBe("screen_view");
    expect(eventNameRange("…params: app, screen_view, {", "screen_view", 0)).not.toBeNull(); // SYNTHETIC: no short name
    expect(eventNameRange("…params: app, screen_view_x (_x), {", "screen_view", 0)).toBeNull(); // SYNTHETIC: a longer name
    // The parameter lines (`    name = value;`) have no prefix and are shown in full, with their highlight.
    for (const l of ev.slice(1)) {
      expect(logPrefixEnd(l.rawText)).toBeNull();
      const p = rawLineParts(l.rawText, e, true);
      expect(p.prefixEnd).toBeNull();
      expect(p.parts.map((x) => x.text).join("")).toBe(l.rawText);
    }
  });

  test("a line with no recognisable prefix is shown in full, as before (context lines, other SDK lines)", () => {
    const e = android[0];
    for (const l of realEvidence(e).filter((x) => x.role === "context")) {
      expect(logPrefixEnd(l.rawText)).toBeNull();
      expect(rawLineParts(l.rawText, e, false).parts).toEqual([{ text: l.rawText, kind: "text", paramIndex: null }]);
    }
    // SYNTHETIC: `Logging event:` not preceded by a tag separator is not a prefix.
    const odd = "Logging event: origin=app,name=x,params=Bundle[{}]";
    expect(logPrefixEnd(odd)).toBeNull();
    expect(rawLineParts(odd, e, true).parts.every((p) => p.kind !== "prefix")).toBe(true);
  });

  test("a prefix containing a parameter-like `=` is not taken for a parameter (SYNTHETIC line)", () => {
    const base = android.find((x) => x.eventName === "screen_view")!;
    const p = base.parameters[0];
    const needle = `${p.shortName ? `${p.name}(${p.shortName})` : p.name}=${p.rawValue}`;
    // SYNTHETIC: the same `name=value` text appears in the tag area before `Logging event:`.
    const line = `2026-12-03 11:20:28.924 -0600 10248  3712 30740 V FA-SVC ${needle} : Logging event: origin=app,name=screen_view(_vs),params=Bundle[{${needle}}]`;
    const end = logPrefixEnd(line)!;
    expect(line.slice(0, end).endsWith(": Logging event:")).toBe(true);
    expect(line.slice(0, end)).toContain(needle);
    // Without `from`, the first occurrence (in the prefix) would be highlighted; with it, the one in the parameters.
    expect(highlightRanges(line, base)[0].start).toBeLessThan(end);
    const { parts } = rawLineParts(line, base, true);
    const mark = parts.find((x) => x.paramIndex === 0)!;
    expect(line.indexOf(mark.text, end)).toBeGreaterThan(end);
    expect(parts.filter((x) => x.kind === "prefix")).toHaveLength(1);
    expect(parts.map((x) => x.text).join("")).toBe(line);
  });

  test("Copy raw lines: the lines exactly as logged, one per line, in log order, each record once", () => {
    const e = android.find((x) => x.capture.rawRecordIds.length > 1)!;
    const ev = realEvidence(e);
    const text = rawLinesText([...ev].reverse());
    expect(text.split("\n")).toEqual(ev.map((l) => l.rawText));
    expect(rawLinesText([...ev, { ...ev[0], role: "typed_source" }]).split("\n")).toHaveLength(ev.length);
  });
});

describe("JSON view: wrap and fold (presentation only)", () => {
  const e = android.find((x) => x.parameters.length >= 4)!;
  const json = eventJson(e);
  const a = annotateEventJson(json, []);
  const ranges = foldRanges(a.lines);

  test("wrap: continuation rows are indented to the line's own indent", () => {
    expect(lineIndent('      "name": "ga_screen_id",')).toBe(6);
    expect(lineIndent("{")).toBe(0);
    expect(a.lines.every((l) => l.text.slice(0, lineIndent(l.text)).trim() === "")).toBe(true);
  });

  test("foldable: each parameter object and the device, app, timestamps and capture objects", () => {
    const objects = ranges.filter((x) => x.paramIndex === null).map((x) => x.label);
    expect(objects).toEqual(["device", "app", "timestamps", "capture"]);
    const params = ranges.filter((x) => x.paramIndex !== null);
    expect(params.map((x) => x.label)).toEqual(e.parameters.map((p) => p.name));
    expect(params.map((x) => x.paramIndex)).toEqual(e.parameters.map((_, i) => i));
    for (const x of ranges) {
      const open = a.lines[x.start - 1].text;
      const close = a.lines[x.end - 1].text;
      expect(open.endsWith("{")).toBe(true);
      expect(close.trim()).toMatch(/^},?$/);
      expect(lineIndent(open)).toBe(lineIndent(close));
    }
    expect(foldKey(params[2])).toBe(paramFoldKey(2));
  });

  test("default: everything open; every line is on screen once", () => {
    const rows = visibleRows(a.lines, ranges, new Set());
    expect(rows.map((x) => x.line.text).join("\n")).toBe(json);
    expect(rows.every((x) => !x.folded)).toBe(true);
  });

  test("folding hides lines but never changes the JSON: rows + hidden lines rebuild it, and Copy JSON copies eventJson(e)", () => {
    const rows = visibleRows(a.lines, ranges, foldAll(ranges, new Set()));
    expect(rows.length).toBeLessThan(a.lines.length);
    expect(rows.flatMap((x) => [x.line, ...x.hidden]).map((l) => l.text).join("\n")).toBe(json);
    expect(eventJson(e)).toBe(json);
    const folded = rows.filter((x) => x.folded);
    expect(folded).toHaveLength(ranges.length);
    for (const x of folded) expect(x.hidden.at(-1)!.no).toBe(x.range!.end);
  });

  test("Fold all never hides a line with a QA finding or a search match", () => {
    const withFinding = annotateEventJson(json, [r("fail", { kind: "parameter", name: e.parameters[1].name, index: 1 })]);
    const hits = new Set([3]);
    const protect = protectedLines(withFinding.lines, hits);
    expect([...protect].map((n) => withFinding.lines[n - 1].paramIndex).sort()).toEqual([1, 3]);
    const keys = foldAll(ranges, protect);
    expect(keys.has(paramFoldKey(1))).toBe(false);
    expect(keys.has(paramFoldKey(3))).toBe(false);
    expect(keys.has(paramFoldKey(0))).toBe(true);
    expect(keys.has("device")).toBe(true);
    const shown = visibleRows(withFinding.lines, ranges, keys).map((x) => x.line.no);
    for (const n of protect) expect(shown).toContain(n);
  });

  test("an empty parameters list and iOS events fold the same way", () => {
    const none: NormalizedEvent = { ...e, parameters: [] };
    const rs = foldRanges(annotateEventJson(eventJson(none), []).lines);
    expect(rs.map((x) => x.label)).toEqual(["device", "app", "timestamps", "capture"]);
    const i = ios.find((x) => x.parameters.length > 3)!;
    const ir = foldRanges(annotateEventJson(eventJson(i), []).lines);
    expect(ir.filter((x) => x.paramIndex !== null)).toHaveLength(i.parameters.length);
  });
});

describe("Payload layout default and toggle", () => {
  /** The payload's width in an Inspector `w` px wide (p-4 on both sides). */
  const payload = (w: number) => w - INSPECTOR_PADDING_PX;
  // Inspector widths on Live (two columns, measured in Chrome), the Timeline's default and minimum side panel.
  const live = { 1280: 762, 1366: 813, 1440: 858, 1920: 1045 } as const;

  test("JSON and Tree: side by side when each side gets at least 23rem; on Live from 1366 px", () => {
    expect(PAYLOAD_SIDE_MIN_PX).toBe(23 * 16);
    for (const view of ["json", "tree"] as const) {
      expect(defaultPayloadLayout(view, payload(live[1280]))).toBe("stacked");
      expect(defaultPayloadLayout(view, payload(live[1366]))).toBe("side");
      expect(defaultPayloadLayout(view, payload(live[1440]))).toBe("side");
      expect(defaultPayloadLayout(view, payload(live[1920]))).toBe("side");
      expect(defaultPayloadLayout(view, payload(440))).toBe("stacked");
      expect(defaultPayloadLayout(view, payload(320))).toBe("stacked");
      // The boundary.
      expect(sideWidth(2 * PAYLOAD_SIDE_MIN_PX + 12)).toBe(PAYLOAD_SIDE_MIN_PX);
      expect(defaultPayloadLayout(view, 2 * PAYLOAD_SIDE_MIN_PX + 12)).toBe("side");
      expect(defaultPayloadLayout(view, 2 * PAYLOAD_SIDE_MIN_PX + 11)).toBe("stacked");
    }
  });

  test("Table: side by side only when each side gets its four-column table (Inspector ≥ 68rem); stacked on Live up to 1920 px", () => {
    for (const w of Object.values(live)) expect(defaultPayloadLayout("table", payload(w))).toBe("stacked");
    expect(defaultPayloadLayout("table", payload(TABLE_BESIDE_RAW_MIN_INSPECTOR))).toBe("side");
    expect(defaultPayloadLayout("table", payload(TABLE_BESIDE_RAW_MIN_INSPECTOR - 1))).toBe("stacked");
  });

  test("not measured yet (0) stacks", () => {
    expect(defaultPayloadLayout("json", 0)).toBe("stacked");
  });

  test("the toggle: a choice that differs from the width's default is kept; choosing the default goes back to auto", () => {
    expect(prefAfterChoice("stacked", "side")).toBe("stacked");
    expect(prefAfterChoice("side", "side")).toBe("auto");
    expect(prefAfterChoice("side", "stacked")).toBe("side");
    expect(effectivePayloadLayout("auto", "json", payload(live[1440]))).toBe("side");
    expect(effectivePayloadLayout("auto", "json", payload(320))).toBe("stacked");
    expect(effectivePayloadLayout("stacked", "json", payload(live[1920]))).toBe("stacked");
    expect(effectivePayloadLayout("side", "table", payload(live[1440]))).toBe("side");
  });
});

describe("Needs attention tab", () => {
  const ids = android.map((x) => x.id).reverse();
  const byId = new Map(android.map((x) => [x.id, x]));
  const dup = (id: string) => r("warning", { kind: "event" }, id, "duplicate");
  const fail = (id: string) => r("fail", { kind: "parameter", name: "ga_previous_screen", index: null }, id);

  afterEach(() => {
    streamTabStore.set("stream");
    narrowTabStore.set("stream");
  });

  test("count and tone: none, warnings only, then a rule failure", () => {
    expect(attentionBadge(needsAttention(ids, byId, new Map()))).toEqual({ count: 0, tone: null });
    const warn = new Map([[ids[0], [dup(ids[0])]], [ids[1], [dup(ids[1])]]]);
    expect(attentionBadge(needsAttention(ids, byId, warn))).toEqual({ count: 2, tone: "warn" });
    const both = new Map([...warn, [ids[5], [fail(ids[5])]]]);
    expect(attentionBadge(needsAttention(ids, byId, both))).toEqual({ count: 3, tone: "error" });
  });

  test("findings arriving never switch the tab; the hero button opens it (and the narrow layout's tab below 1024 px)", () => {
    expect(streamTabStore.get()).toBe("stream");
    // The workbench recomputes the list when findings arrive; nothing it calls touches the tab stores.
    attentionBadge(needsAttention(ids, byId, new Map([[ids[0], [fail(ids[0])]]])));
    expect(streamTabStore.get()).toBe("stream");
    openNeedsAttention(false);
    expect(streamTabStore.get()).toBe("attention");
    expect(narrowTabStore.get()).toBe("stream");
    openNeedsAttention(true);
    expect(narrowTabStore.get()).toBe("attention");
  });

  test("↑ ↓ Home End move through whichever list the tab shows", () => {
    const list = ["a", "b", "c"];
    expect(stepSelection(list, null, "ArrowDown")).toBe("a");
    expect(stepSelection(list, null, "ArrowUp")).toBe("a");
    expect(stepSelection(list, "a", "ArrowDown")).toBe("b");
    expect(stepSelection(list, "c", "ArrowDown")).toBe("c");
    expect(stepSelection(list, "b", "ArrowUp")).toBe("a");
    expect(stepSelection(list, "b", "Home")).toBe("a");
    expect(stepSelection(list, "a", "End")).toBe("c");
    // The selected event is not in this list (selected from the other tab): ↓ starts at the top.
    expect(stepSelection(list, "zzz", "ArrowDown")).toBe("a");
    expect(stepSelection(list, "a", "Enter")).toBeNull();
    expect(stepSelection([], "a", "ArrowDown")).toBeNull();
  });
});

describe("UI preferences: the Inspector's settings", () => {
  const stub = () => {
    const m = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) });
    return m;
  };
  afterEach(() => vi.unstubAllGlobals());

  test("defaults: auto layout, JSON view, wrap on, prefix shown; also without storage", () => {
    stub();
    expect(loadInspectorPrefs()).toEqual({ payloadLayout: "auto", view: "json", wrap: true, params: "compact", showPrefix: true });
    vi.stubGlobal("localStorage", undefined);
    expect(loadInspectorPrefs()).toEqual(DEFAULT_INSPECTOR_PREFS);
    expect(() => saveInspectorPrefs({ ...DEFAULT_INSPECTOR_PREFS, wrap: false })).not.toThrow();
  });

  test("read and write round-trip; invalid fields fall back one by one", () => {
    const m = stub();
    saveInspectorPrefs({ payloadLayout: "stacked", view: "table", wrap: false, params: "full", showPrefix: false });
    expect(loadInspectorPrefs()).toEqual({ payloadLayout: "stacked", view: "table", wrap: false, params: "full", showPrefix: false });
    m.set(PREFS_KEY, JSON.stringify({ inspector: { payloadLayout: "diagonal", view: "tree", wrap: "yes", params: "tiny", showPrefix: false } }));
    expect(loadInspectorPrefs()).toEqual({ payloadLayout: "auto", view: "tree", wrap: true, params: "compact", showPrefix: false });
    expect(parseInspectorPrefs(null)).toEqual(DEFAULT_INSPECTOR_PREFS);
    expect(parseInspectorPrefs([1])).toEqual(DEFAULT_INSPECTOR_PREFS);
  });

  test("the other preferences and the Inspector's are saved separately and both kept", () => {
    stub();
    saveInspectorPrefs({ ...DEFAULT_INSPECTOR_PREFS, view: "tree" });
    savePrefs({ packageName: "com.example.app", deviceId: null, recentPackages: [], theme: "dark" });
    expect(loadInspectorPrefs().view).toBe("tree");
    saveInspectorPrefs({ ...DEFAULT_INSPECTOR_PREFS, wrap: false });
    expect(loadPrefs()).toMatchObject({ packageName: "com.example.app", theme: "dark" });
    expect(loadInspectorPrefs()).toMatchObject({ view: "json", wrap: false });
  });
});
