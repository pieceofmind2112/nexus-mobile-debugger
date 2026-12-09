/**
 * Identifier redaction, shared by `pnpm redact` (fixtures) and the UI's
 * export dialog (spec §6F "redaction preview before export").
 *
 * Replacements are deterministic within one Redactor and keep the original
 * shape (a gmp_app_id stays gmp_app_id-shaped, a UUID stays a UUID), so a
 * redacted log still parses the same way and a redacted export still imports.
 *
 * Only identifiers are replaced. Event names, parameter names and other
 * values are left exactly as logged. This is not anonymisation: review the
 * preview before sharing a file.
 *
 * Browser-safe: no Node imports.
 */
import type { EventExport, SessionExport } from "./export-format.ts";
import type { JsonValue, NormalizedEvent, Parameter } from "./schemas.ts";

export const REDACTION_RULES = {
  gmp_app_id: "Firebase app ids (1:…:android:… / 1:…:ios:…)",
  uuid: "UUIDs (advertising id, app-generated ids, …)",
  ga_session_id: "GA session id values (ga_session_id / _sid)",
  instance_ids: "Upload-batch identity fields (app_instance_id, firebase_instance_id, resettable_device_id, dev_cert_hash, consent_*)",
  device_serial: "The device serial or iOS UDID (exports only)",
  user_id: "user_id parameter values that are not UUIDs (UUID-shaped ones are counted under uuid)",
} as const;
export type RedactionRule = keyof typeof REDACTION_RULES;
export const ALL_REDACTION_RULES = Object.keys(REDACTION_RULES) as RedactionRule[];

export interface RedactOptions {
  /** Up to this many before/after samples (default 25). */
  maxSamples?: number;
  /** The rules to apply (default: all). The file records exactly these. */
  rules?: readonly RedactionRule[];
}

/** The chosen rules in canonical order (as REDACTION_RULES lists them), without duplicates. */
export const orderedRules = (rules: readonly RedactionRule[]) => ALL_REDACTION_RULES.filter((r) => rules.includes(r));

function counterMap(make: (n: number) => string) {
  const seen = new Map<string, string>();
  return (original: string) => {
    let v = seen.get(original);
    if (v === undefined) {
      v = make(seen.size + 1);
      seen.set(original, v);
    }
    return v;
  };
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const GMP_RE = /\b1:\d{6,}:(android|ios):[0-9a-f]+\b/g;
const UUID_RE = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const SID_RE = /(ga_session_id\(_sid\)[=,] ?)(\d+)/g;
/** iOS NSDictionary text: `    ga_session_id (_sid) = 1764782340;` */
const SID_IOS_RE = /(ga_session_id \(_sid\) = )(\d+)(?=;)/g;
/** Android Bundle text `user_id=VALUE` and iOS `    user_id = VALUE;`. Applied after the UUID rule. */
const USER_ID_ANDROID_RE = /(\buser_id(?:\(_uid\))?=)([^,}\]]*)/g;
const USER_ID_IOS_RE = /(^ {4}user_id(?: \(_uid\))? = )(.*)(?=;$)/gm;
const REDACTED_UUID = /^00000000-0000-4000-8000-\d{12}$/;
const INSTANCE_RE = /((?:app_instance_id|firebase_instance_id|resettable_device_id|dev_cert_hash|consent_signals|consent_diagnostics): )(\S+)/g;

export interface Redactor {
  /** Applies the text rules, in the same order `pnpm redact` always has. */
  text(s: string): string;
  /** A GA session id value on its own (a parameter value, not log text). */
  gaSessionId(v: string): string;
  /** A user_id parameter value on its own: UUIDs as by the uuid rule, anything else replaced too. */
  userId(v: string): string;
  /** Registers device serials to replace (exports only). */
  addSerial(serial: string): void;
  serial(v: string): string;
  readonly counts: Readonly<Record<RedactionRule, number>>;
}

export function createRedactor(opts: { rules?: readonly RedactionRule[] } = {}): Redactor {
  const enabled = new Set<RedactionRule>(opts.rules ?? ALL_REDACTION_RULES);
  const on = (r: RedactionRule) => enabled.has(r);
  const gmpIds = new Map<string, string>();
  // Keeps the platform word, so an iOS app id stays an iOS app id.
  const gmp = (m: string) => {
    let v = gmpIds.get(m);
    if (v === undefined) {
      const n = gmpIds.size + 1;
      v = `1:${pad(n, 12)}:${m.includes(":ios:") ? "ios" : "android"}:${pad(n, 16)}`;
      gmpIds.set(m, v);
    }
    return v;
  };
  const userId = counterMap((n) => `REDACTED-USER-${n}`);
  const user = (p: string, v: string) => (!on("user_id") || v === "" || REDACTED_UUID.test(v) ? p + v : (counts.user_id++, p + userId(v)));
  const uuid = counterMap((n) => `00000000-0000-4000-8000-${pad(n, 12)}`);
  const sid = counterMap((n) => String(1000000000 + n));
  const opaque = counterMap((n) => `REDACTED${pad(n, 4)}`);
  const serialMap = counterMap((n) => `REDACTED-DEVICE-${n}`);
  const serials = new Set<string>();
  const counts: Record<RedactionRule, number> = { gmp_app_id: 0, uuid: 0, ga_session_id: 0, instance_ids: 0, device_serial: 0, user_id: 0 };
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let serialRe: RegExp | null = null;

  return {
    counts,
    text(s) {
      let out = s;
      if (on("gmp_app_id")) out = out.replace(GMP_RE, (m) => (counts.gmp_app_id++, gmp(m)));
      if (on("uuid")) out = out.replace(UUID_RE, (m) => (counts.uuid++, uuid(m.toLowerCase())));
      if (on("ga_session_id")) {
        out = out
          .replace(SID_RE, (_m, p: string, v: string) => (counts.ga_session_id++, p + sid(v)))
          .replace(SID_IOS_RE, (_m, p: string, v: string) => (counts.ga_session_id++, p + sid(v)));
      }
      if (on("instance_ids")) out = out.replace(INSTANCE_RE, (_m, p: string, v: string) => (counts.instance_ids++, p + opaque(v)));
      if (on("user_id")) {
        out = out.replace(USER_ID_ANDROID_RE, (_m, p: string, v: string) => user(p, v)).replace(USER_ID_IOS_RE, (_m, p: string, v: string) => user(p, v));
      }
      if (serialRe && on("device_serial")) out = out.replace(serialRe, (m) => (counts.device_serial++, serialMap(m)));
      return out;
    },
    gaSessionId(v) {
      if (!on("ga_session_id")) return this.text(v);
      counts.ga_session_id++;
      return sid(v);
    },
    userId(v) {
      const t = this.text(v);
      return user("", t);
    },
    addSerial(serial) {
      if (!serial || serials.has(serial)) return;
      serials.add(serial);
      serialRe = new RegExp([...serials].sort((a, b) => b.length - a.length).map(escape).join("|"), "g");
    },
    serial(v) {
      if (!on("device_serial") || !serials.has(v)) return v;
      counts.device_serial++;
      return serialMap(v);
    },
  };
}

const isSessionIdParam = (p: Parameter) => p.name === "ga_session_id" || p.shortName === "_sid";
const isUserIdParam = (p: Parameter) => p.name === "user_id";

function redactJson(v: JsonValue, r: Redactor): JsonValue {
  if (typeof v === "string") return r.text(v);
  if (Array.isArray(v)) return v.map((x) => redactJson(x, r));
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redactJson(x as JsonValue, r)]));
  return v;
}

function redactParameter(p: Parameter, r: Redactor): Parameter {
  if (isSessionIdParam(p)) {
    const rawValue = r.gaSessionId(p.rawValue);
    const out: Parameter = { ...p, rawValue };
    if (p.value !== undefined) out.value = typeof p.value === "number" ? Number(rawValue) : typeof p.value === "string" ? rawValue : redactJson(p.value, r);
    return out;
  }
  if (isUserIdParam(p)) {
    const rawValue = r.userId(p.rawValue);
    const out: Parameter = { ...p, rawValue };
    if (p.value !== undefined) out.value = typeof p.value === "string" ? rawValue : redactJson(p.value, r);
    return out;
  }
  const out: Parameter = { ...p, rawValue: r.text(p.rawValue) };
  if (p.value !== undefined) out.value = redactJson(p.value, r);
  return out;
}

/**
 * One parameter value on its own (Milestone 18: a comparison's before and
 * after in the QA report), treated as `redactEvent` treats that parameter.
 */
export function redactParameterValue(name: string, rawValue: string, r: Redactor): string {
  if (name === "ga_session_id" || name === "_sid") return r.gaSessionId(rawValue);
  if (name === "user_id") return r.userId(rawValue);
  return r.text(rawValue);
}

export function redactEvent(e: NormalizedEvent, r: Redactor): NormalizedEvent {
  return {
    ...e,
    device: { ...e.device, id: r.serial(e.device.id) },
    app: { ...e.app, ...(e.app.gmpAppId !== undefined ? { gmpAppId: r.text(e.app.gmpAppId) } : {}) },
    parameters: e.parameters.map((p) => redactParameter(p, r)),
    warnings: e.warnings.map((w) => r.text(w)),
    ...(e.capture.ios?.sdkLoggedParameters
      ? { capture: { ...e.capture, ios: { ...e.capture.ios, sdkLoggedParameters: e.capture.ios.sdkLoggedParameters.map((p) => redactParameter(p, r)) } } }
      : {}),
  };
}

export interface RedactionSample {
  where: string;
  before: string;
  after: string;
}

export interface RedactionResult<T> {
  value: T;
  replacements: number;
  byRule: Readonly<Record<RedactionRule, number>>;
  /** Up to `maxSamples` changed strings, in file order. */
  samples: RedactionSample[];
}

function sampler(max: number) {
  const samples: RedactionSample[] = [];
  return {
    samples,
    track(where: string, before: string, after: string) {
      if (before !== after && samples.length < max) samples.push({ where, before, after });
      return after;
    },
  };
}

const total = (c: Record<RedactionRule, number>) => Object.values(c).reduce((a, b) => a + b, 0);

/** A redacted copy of a session export, with what changed. The input is not modified. */
export function redactSessionExport(x: SessionExport, opts: RedactOptions = {}): RedactionResult<SessionExport> {
  const chosen = orderedRules(opts.rules ?? ALL_REDACTION_RULES);
  const r = createRedactor({ rules: chosen });
  r.addSerial(x.session.device_id);
  const t = sampler(opts.maxSamples ?? 25);
  const rawRecords = x.rawRecords.map((rec) => ({ ...rec, raw_text: t.track(`raw record ${rec.id}`, rec.raw_text, r.text(rec.raw_text)) }));
  const events = x.events.map((e) => {
    const event = redactEvent(e.event, r);
    e.event.parameters.forEach((p, i) => t.track(`${e.event.eventName} · ${p.name}`, p.rawValue, event.parameters[i].rawValue));
    return { ...e, event };
  });
  const session = {
    ...x.session,
    device_id: r.serial(x.session.device_id),
    gmp_app_id: x.session.gmp_app_id === null ? null : r.text(x.session.gmp_app_id),
    collector_command: x.session.collector_command.map((c) => r.text(c)),
    end_reason: x.session.end_reason === null ? null : r.text(x.session.end_reason),
  };
  const device = x.device ? { ...x.device, id: r.serial(x.device.id) } : null;
  const rejectedEvents = x.rejectedEvents.map((e) => ({ ...e, reason: r.text(e.reason) }));
  const diagnostics = x.diagnostics.map((d) => ({ ...d, message: r.text(d.message) }));
  const replacements = total(r.counts);
  return {
    // `rules`: the rules that were applied (chosen), whether or not each matched something.
    value: { ...x, redaction: { rules: chosen, replacements }, session, device, rawRecords, events, rejectedEvents, diagnostics },
    replacements,
    byRule: { ...r.counts },
    samples: t.samples,
  };
}

/** A redacted copy of a single-event export. */
export function redactEventExport(x: EventExport, opts: RedactOptions = {}): RedactionResult<EventExport> {
  const chosen = orderedRules(opts.rules ?? ALL_REDACTION_RULES);
  const r = createRedactor({ rules: chosen });
  r.addSerial(x.event.device.id);
  const t = sampler(opts.maxSamples ?? 25);
  const evidence = x.evidence.map((l) => ({ ...l, rawText: t.track(`raw record ${l.rawRecordId}`, l.rawText, r.text(l.rawText)) }));
  const event = redactEvent(x.event, r);
  x.event.parameters.forEach((p, i) => t.track(`${x.event.eventName} · ${p.name}`, p.rawValue, event.parameters[i].rawValue));
  const replacements = total(r.counts);
  return { value: { ...x, redaction: { rules: chosen, replacements }, event, evidence }, replacements, byRule: { ...r.counts }, samples: t.samples };
}

/** A redacted copy of an event list (the CSV export), one redactor across all events so placeholders stay consistent. */
export function redactEvents(events: readonly NormalizedEvent[], opts: RedactOptions = {}): RedactionResult<NormalizedEvent[]> & { rules: RedactionRule[] } {
  const chosen = orderedRules(opts.rules ?? ALL_REDACTION_RULES);
  const r = createRedactor({ rules: chosen });
  for (const e of events) r.addSerial(e.device.id);
  const t = sampler(opts.maxSamples ?? 25);
  const value = events.map((e) => {
    const out = redactEvent(e, r);
    e.parameters.forEach((p, i) => t.track(`${e.eventName} · ${p.name}`, p.rawValue, out.parameters[i].rawValue));
    return out;
  });
  return { value, replacements: total(r.counts), byRule: { ...r.counts }, samples: t.samples, rules: chosen };
}
