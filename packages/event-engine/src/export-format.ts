/**
 * Export files (spec §6F) and the checks an import runs on them.
 *
 *  - `nexus-mobile.session`: a whole local capture session. Lossless: the session
 *    row, every raw log record (exact text, original ids), the events as
 *    stored with their evidence links, rejected events and diagnostics. The
 *    agent imports it back into SQLite ("reopen locally").
 *  - `nexus-mobile.event`: one event with its evidence lines. Self-contained, for
 *    sharing; it is not importable.
 *
 * Raw records are listed once and referenced by id. Row-shaped parts keep the
 * agent's column names (snake_case), as the REST API does.
 *
 * Browser-safe: imports nothing from Node. An import file is untrusted input,
 * so the schemas are strict (unknown keys are refused) and bounded.
 */
import { z } from "zod";
import { AppIdentifierSchema, EVENT_MODEL_VERSION, jsonDepth, NormalizedEventSchema, PlatformSchema, type NormalizedEvent } from "./schemas.ts";
import { RULES_FORMAT_VERSION, RuleSetSchema, type RuleSet } from "./qa/rules.ts";
import type { QaResult, QaSummary } from "./qa/evaluate.ts";

export const SESSION_EXPORT_FORMAT = "nexus-mobile.session";
export const EVENT_EXPORT_FORMAT = "nexus-mobile.event";
// legacy-ga4md: the Milestone 7 ids. Imports read them (as the new ids); exports never write them. Remove in M9.
export const LEGACY_SESSION_EXPORT_FORMAT = "ga4md.session";
// legacy-ga4md: see LEGACY_SESSION_EXPORT_FORMAT. Remove in M9.
export const LEGACY_EVENT_EXPORT_FORMAT = "ga4md.event";
export const isSessionExportFormat = (f: unknown) => f === SESSION_EXPORT_FORMAT || f === LEGACY_SESSION_EXPORT_FORMAT;
export const isEventExportFormat = (f: unknown) => f === EVENT_EXPORT_FORMAT || f === LEGACY_EVENT_EXPORT_FORMAT;
/**
 * Bump on any incompatible change to the export files.
 *  - 1: Milestone 3.
 *  - 2: adds the optional `qa` section (rule set used and QA findings). Events
 *    and everything else are unchanged, so version 1 files still import.
 */
export const EXPORT_FORMAT_VERSION = 2;
/**
 *  - 3: adds the optional session fields `capture_mode` and `platform_details`
 *    (iOS captures). A session that has neither is still written as version 2,
 *    so Android exports are unchanged and older builds keep reading them.
 */
export const EXPORT_FORMAT_VERSION_IOS = 3;
/** Versions an import accepts. */
export const IMPORTABLE_FORMAT_VERSIONS: readonly number[] = [1, 2, 3];
/*
 * Milestone 7 adds the optional session field `pauses` without a version bump.
 * It is written only when the session was paused at least once, so other
 * exports are byte-for-byte what M6 wrote. An older build refuses a file that
 * has it (the session schema is strict: "unrecognized key"), so it is never
 * misread; files without it import everywhere.
 */

/** Limits for an import. The agent's body limit (64 MiB) bounds the total as well. */
export const IMPORT_LIMITS = {
  rawRecords: 1_000_000,
  events: 250_000,
  rejectedEvents: 100_000,
  diagnostics: 100_000,
  evidencePerEvent: 10_000,
  rawTextChars: 256 * 1024,
  textChars: 64 * 1024,
  /** Deepest allowed nesting anywhere in the file (the envelope itself uses about 8). */
  jsonDepth: 64,
  qaFindings: 2_000_000,
} as const;

const SESSION_STATUSES = ["starting", "running", "device_disconnected", "restarting", "paused", "stopping", "stopped", "failed", "aborted"] as const;
const TERMINAL_STATUSES = ["stopped", "failed", "aborted"] as const;

const idOf = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[A-Za-z0-9_-]{1,80}$`), `must look like ${prefix}_…`);
export const SessionIdSchema = idOf("ses");
export const EventIdSchema = idOf("evt");
const RejectedIdSchema = idOf("rej");
const DiagnosticIdSchema = idOf("diag");
/** Same rule as the agent's device id check (adb serials, simulator UDIDs). */
export const DeviceIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/, "invalid device id");
const RawIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const IsoSchema = z.iso.datetime({ offset: true });
const text = (max: number = IMPORT_LIMITS.textChars) => z.string().max(max);
const LogTagsSchema = z.record(z.string().regex(/^[A-Za-z0-9._-]{1,128}$/), text(1024));

/** Milestone 7: one pause of the capture, host clock. Same meaning as PauseInterval in the protocol. */
export const ExportedPauseSchema = z
  .object({
    startedAt: IsoSchema,
    endedAt: IsoSchema.nullable(),
    endReason: z.enum(["resumed", "stopped", "agent_exited_without_stopping"]).nullable(),
  })
  .strict();
export type ExportedPause = z.infer<typeof ExportedPauseSchema>;

export const ExportedSessionSchema = z
  .object({
    id: SessionIdSchema,
    device_id: DeviceIdSchema,
    platform: PlatformSchema,
    app_identifier: AppIdentifierSchema,
    app_version: text(256).nullable(),
    app_version_code: text(256).nullable(),
    gmp_app_id: text(256).nullable(),
    android_user: z.number().int().min(0).max(1_000_000).nullable(),
    started_at: IsoSchema,
    ended_at: IsoSchema.nullable(),
    status: z.enum(SESSION_STATUSES),
    end_reason: text(1024).nullable(),
    device_start_epoch_ms: z.number().int().nullable(),
    collector_command: z.array(text(1024)).max(64),
    parser_version: text(64),
    log_tags_before: LogTagsSchema.nullable(),
    log_tags_after: LogTagsSchema.nullable(),
    log_tags_restored: z.union([z.literal(0), z.literal(1)]).nullable(),
    cleanup_pending: z.union([z.literal(0), z.literal(1)]),
    /** Set when the session itself came from an import. Replaced on the next import. */
    imported_at: IsoSchema.nullable().optional(),
    /** formatVersion 3: iOS "stream" or "launch_debug". */
    capture_mode: z.enum(["stream", "launch_debug"]).optional(),
    /** formatVersion 3: what an iOS capture depended on (tool versions, DEVELOPER_DIR, device clock source). */
    platform_details: z.record(z.string().max(128), z.json()).optional(),
    /** Milestone 7 (optional, no version bump): the capture's pauses, oldest first. */
    pauses: z.array(ExportedPauseSchema).max(100_000).optional(),
  })
  .strict();
export type ExportedSession = z.infer<typeof ExportedSessionSchema>;

export const ExportedDeviceSchema = z
  .object({
    id: DeviceIdSchema,
    platform: PlatformSchema,
    model: text(256).nullable(),
    os_version: text(256).nullable(),
    first_seen_at: IsoSchema,
    last_seen_at: IsoSchema,
  })
  .strict();
export type ExportedDevice = z.infer<typeof ExportedDeviceSchema>;

export const ExportedRawRecordSchema = z
  .object({
    id: RawIdSchema,
    seq: z.number().int().min(0),
    received_at: IsoSchema,
    source: text(64),
    raw_text: text(IMPORT_LIMITS.rawTextChars),
    parse_status: text(64),
  })
  .strict();
export type ExportedRawRecord = z.infer<typeof ExportedRawRecordSchema>;

export const EvidenceLinkSchema = z.object({ rawRecordId: RawIdSchema, role: text(64) }).strict();

export const ExportedEventSchema = z
  .object({
    event: NormalizedEventSchema,
    /** The agent applied parameter types from an upload batch dump. */
    typesUpgraded: z.boolean(),
    evidence: z.array(EvidenceLinkSchema).max(IMPORT_LIMITS.evidencePerEvent),
  })
  .strict();
export type ExportedEvent = z.infer<typeof ExportedEventSchema>;

export const ExportedRejectedSchema = z
  .object({
    id: RejectedIdSchema,
    event_name: text(1024),
    reason: text(),
    app_identifier: text(256),
    device_timestamp: text(64).nullable(),
    device_epoch_ms: z.number().int().nullable(),
    received_timestamp: IsoSchema,
    parser_version: text(64),
    rawRecordIds: z.array(RawIdSchema).max(IMPORT_LIMITS.evidencePerEvent),
  })
  .strict();
export type ExportedRejected = z.infer<typeof ExportedRejectedSchema>;

export const ExportedDiagnosticSchema = z
  .object({
    id: DiagnosticIdSchema,
    source: z.enum(["parser", "agent"]),
    code: text(128),
    severity: z.enum(["info", "warning", "error"]),
    message: text(),
    created_at: IsoSchema,
    rawRecordIds: z.array(RawIdSchema).max(IMPORT_LIMITS.evidencePerEvent),
  })
  .strict();
export type ExportedDiagnostic = z.infer<typeof ExportedDiagnosticSchema>;

export const RedactionInfoSchema = z
  .object({
    /** Rule ids applied (see redact.ts). */
    rules: z.array(text(64)).max(32),
    replacements: z.number().int().min(0),
  })
  .strict();
export type RedactionInfo = z.infer<typeof RedactionInfoSchema>;

// --- QA section (formatVersion 2) ----------------------------------------------

const QaTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("event") }).strict(),
  z.object({ kind: z.literal("parameter"), name: text(1024), index: z.number().int().min(0).nullable() }).strict(),
  z.object({ kind: z.literal("item"), parameter: text(1024), index: z.number().int().min(0), path: text(4096) }).strict(),
]);

export const QaResultSchema = z
  .object({
    id: text(8192),
    eventId: text(128),
    eventName: text(1024),
    check: z.enum(["required", "type", "text_format", "allowed_values", "event_name", "items_structure", "duplicate"]),
    status: z.enum(["pass", "fail", "warning", "not_checkable"]),
    heuristic: z.boolean(),
    rulePath: text(4096),
    ruleLabel: text(4096),
    target: QaTargetSchema,
    message: text(),
    /** Allowed-value lists can be long (up to 1000 values of 1000 characters). */
    expected: text(1_100_000).optional(),
    relatedEventIds: z.array(text(128)).max(IMPORT_LIMITS.events).optional(),
  })
  .strict();

export const QaSummarySchema = z
  .object({
    events: z.number().int().min(0),
    eventsWithFindings: z.number().int().min(0),
    pass: z.number().int().min(0),
    fail: z.number().int().min(0),
    warning: z.number().int().min(0),
    not_checkable: z.number().int().min(0),
  })
  .strict();

const qaCommon = {
  /** QA_ENGINE_VERSION that computed the results. */
  engineVersion: text(32),
  rulesFormatVersion: z.literal(RULES_FORMAT_VERSION),
  computedAt: IsoSchema,
  /** The rule set the results were computed with (the app's stored set, or the defaults). */
  ruleSet: RuleSetSchema,
  /** Stored revision of that rule set; null when the app had no stored rules (defaults). */
  ruleSetRevision: z.number().int().min(1).nullable(),
};

/**
 * Session export: the findings (every result that is not a pass) and counts
 * of all results. Computed when the file was exported; an import validates
 * this section but does not trust or store it (findings are recomputed with
 * the importing machine's rules).
 */
export const SessionQaSchema = z
  .object({ ...qaCommon, summary: QaSummarySchema, findings: z.array(QaResultSchema).max(IMPORT_LIMITS.qaFindings) })
  .strict();
export type SessionQa = z.infer<typeof SessionQaSchema>;

/** Event export: every result for the event, passes included. */
export const EventQaSchema = z.object({ ...qaCommon, results: z.array(QaResultSchema).max(100_000) }).strict();
export type EventQa = z.infer<typeof EventQaSchema>;

export interface QaSnapshot {
  engineVersion: string;
  computedAt: string;
  ruleSet: RuleSet;
  ruleSetRevision: number | null;
}

export function buildSessionQa(snap: QaSnapshot, results: readonly QaResult[], summary: QaSummary): SessionQa {
  return { ...snapToQa(snap), summary, findings: results.filter((r) => r.status !== "pass") };
}

export function buildEventQa(snap: QaSnapshot, results: readonly QaResult[]): EventQa {
  return { ...snapToQa(snap), results: [...results] };
}

function snapToQa(s: QaSnapshot) {
  return { engineVersion: s.engineVersion, rulesFormatVersion: RULES_FORMAT_VERSION, computedAt: s.computedAt, ruleSet: s.ruleSet, ruleSetRevision: s.ruleSetRevision };
}

const envelope = {
  /** Exports write EXPORT_FORMAT_VERSION; imports accept IMPORTABLE_FORMAT_VERSIONS. */
  formatVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  eventModelVersion: z.literal(EVENT_MODEL_VERSION),
  exportedAt: IsoSchema,
  agentVersion: text(64),
  parserVersions: z.object({ android: text(64), ios: text(64) }).strict(),
  /** null: the file holds the raw device logs exactly as captured. */
  redaction: RedactionInfoSchema.nullable(),
};

export const SessionExportSchema = z
  .object({
    /** Read as either id, always the new one in the parsed value (legacy-ga4md: drop the old id in M9). */
    format: z.literal([SESSION_EXPORT_FORMAT, LEGACY_SESSION_EXPORT_FORMAT]).transform(() => SESSION_EXPORT_FORMAT),
    ...envelope,
    session: ExportedSessionSchema,
    device: ExportedDeviceSchema.nullable(),
    rawRecords: z.array(ExportedRawRecordSchema).max(IMPORT_LIMITS.rawRecords),
    /** In the order the agent stored them. */
    events: z.array(ExportedEventSchema).max(IMPORT_LIMITS.events),
    rejectedEvents: z.array(ExportedRejectedSchema).max(IMPORT_LIMITS.rejectedEvents),
    diagnostics: z.array(ExportedDiagnosticSchema).max(IMPORT_LIMITS.diagnostics),
    /** formatVersion 2 only. */
    qa: SessionQaSchema.optional(),
  })
  .strict()
  .superRefine((x, ctx) => {
    if (x.formatVersion === 1 && x.qa !== undefined) ctx.addIssue({ code: "custom", path: ["qa"], message: "formatVersion 1 files have no qa section" });
    for (const k of ["capture_mode", "platform_details"] as const) {
      if (x.formatVersion < 3 && x.session[k] !== undefined) ctx.addIssue({ code: "custom", path: ["session", k], message: `formatVersion ${x.formatVersion} files have no ${k}` });
    }
  });
export type SessionExport = z.infer<typeof SessionExportSchema>;

export const EvidenceLineSchema = z.object({
  rawRecordId: z.number().int(),
  /** `context`, `event` or `typed_source` today; unknown roles are shown as they are. */
  role: z.string(),
  rawText: z.string(),
  receivedAt: z.string(),
  parseStatus: z.string(),
});
export type EvidenceLine = z.infer<typeof EvidenceLineSchema>;

export const EventExportSchema = z
  .object({
    // legacy-ga4md: read as either id. Remove LEGACY_EVENT_EXPORT_FORMAT in M9.
    format: z.literal([EVENT_EXPORT_FORMAT, LEGACY_EVENT_EXPORT_FORMAT]).transform(() => EVENT_EXPORT_FORMAT),
    ...envelope,
    event: NormalizedEventSchema,
    evidence: z.array(EvidenceLineSchema.strict()),
    /** formatVersion 2: QA results for this event. Absent when none were computed. */
    qa: EventQaSchema.optional(),
  })
  .strict();
export type EventExport = z.infer<typeof EventExportSchema>;

export interface ExportMeta {
  exportedAt: string;
  agentVersion: string;
  parserVersions: { android: string; ios: string };
}

export function buildEventExport(event: NormalizedEvent, evidence: readonly EvidenceLine[], meta: ExportMeta, qa?: EventQa): EventExport {
  return {
    format: EVENT_EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    eventModelVersion: EVENT_MODEL_VERSION,
    exportedAt: meta.exportedAt,
    agentVersion: meta.agentVersion,
    parserVersions: meta.parserVersions,
    redaction: null,
    event,
    evidence: evidence.map((l) => ({ rawRecordId: l.rawRecordId, role: l.role, rawText: l.rawText, receivedAt: l.receivedAt, parseStatus: l.parseStatus })),
    ...(qa ? { qa } : {}),
  };
}

/** JSON text with object keys sorted, to compare values regardless of key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v !== null && typeof v === "object") {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

export const isTerminalStatus = (s: string) => (TERMINAL_STATUSES as readonly string[]).includes(s);

export type SessionExportCheck = { ok: true; value: SessionExport } | { ok: false; code: string; issues: string[] };

/**
 * Everything an import must hold before it touches the database: the shape
 * (strict, bounded), known versions, and that every reference inside the
 * file points at something in the file.
 */
export function checkSessionExport(data: unknown): SessionExportCheck {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { ok: false, code: "not_an_export", issues: ["the file is not a JSON object"] };
  const head = data as Record<string, unknown>;
  if (!isSessionExportFormat(head.format)) {
    const hint = isEventExportFormat(head.format) ? " (this is a single-event export; only session exports can be imported)" : "";
    return { ok: false, code: "not_a_session_export", issues: [`format is ${JSON.stringify(head.format)}, expected "${SESSION_EXPORT_FORMAT}"${hint}`] };
  }
  if (typeof head.formatVersion !== "number" || !IMPORTABLE_FORMAT_VERSIONS.includes(head.formatVersion)) {
    return {
      ok: false,
      code: "unsupported_version",
      issues: [`formatVersion ${JSON.stringify(head.formatVersion)} is not supported (this agent reads ${IMPORTABLE_FORMAT_VERSIONS.join(" and ")})`],
    };
  }
  if (head.eventModelVersion !== EVENT_MODEL_VERSION) {
    return { ok: false, code: "unsupported_version", issues: [`eventModelVersion ${JSON.stringify(head.eventModelVersion)} is not supported (this agent reads ${EVENT_MODEL_VERSION})`] };
  }
  if (jsonDepth(data, IMPORT_LIMITS.jsonDepth) > IMPORT_LIMITS.jsonDepth) {
    return { ok: false, code: "too_deep", issues: [`values are nested deeper than ${IMPORT_LIMITS.jsonDepth} levels`] };
  }
  const parsed = SessionExportSchema.safeParse(data);
  if (!parsed.success) {
    return { ok: false, code: "invalid_export", issues: parsed.error.issues.slice(0, 20).map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`) };
  }
  const x = parsed.data;
  const issues: string[] = [];
  const s = x.session;
  if (x.device && x.device.id !== s.device_id) issues.push(`device.id ${x.device.id} differs from session.device_id ${s.device_id}`);

  const rawIds = new Set<number>();
  for (const r of x.rawRecords) {
    if (rawIds.has(r.id)) issues.push(`raw record id ${r.id} appears twice`);
    rawIds.add(r.id);
  }
  const missing = (ids: readonly number[], where: string) => {
    for (const id of ids) if (!rawIds.has(id)) issues.push(`${where} refers to raw record ${id}, which the file does not contain`);
  };

  const ids = new Set<string>();
  const unique = (id: string) => {
    if (ids.has(id)) issues.push(`id ${id} appears twice`);
    ids.add(id);
  };
  const rawEvents = (data as { events: Array<{ event: unknown }> }).events;
  for (const [i, e] of x.events.entries()) {
    // Keep the event exactly as the file has it (key order included), so a
    // reopened session stores the same JSON text. Zod drops unknown keys from
    // its output, so a difference means the file carries fields the model does
    // not know: refuse rather than silently lose them.
    const original = rawEvents[i].event;
    if (canonicalJson(original) !== canonicalJson(e.event)) {
      issues.push(`events[${i}] (${e.event.id}): has fields the event model does not define`);
      continue;
    }
    e.event = original as NormalizedEvent;
    const ev = e.event;
    const where = `events[${i}] (${ev.id})`;
    if (!EventIdSchema.safeParse(ev.id).success) issues.push(`${where}: id must look like evt_…`);
    unique(ev.id);
    if (ev.sessionId !== s.id) issues.push(`${where}: sessionId ${ev.sessionId} is not the session ${s.id}`);
    if (ev.platform !== s.platform) issues.push(`${where}: platform ${ev.platform} differs from the session's ${s.platform}`);
    if (ev.device.id !== s.device_id) issues.push(`${where}: device ${ev.device.id} differs from the session's ${s.device_id}`);
    missing(ev.capture.rawRecordIds, `${where} capture.rawRecordIds`);
    missing(ev.capture.typedFromRawRecordIds ?? [], `${where} capture.typedFromRawRecordIds`);
    missing(e.evidence.map((l) => l.rawRecordId), `${where} evidence`);
    if (issues.length > 50) break;
  }
  for (const r of x.rejectedEvents) {
    unique(r.id);
    missing(r.rawRecordIds, `rejected event ${r.id}`);
  }
  for (const d of x.diagnostics) {
    unique(d.id);
    missing(d.rawRecordIds, `diagnostic ${d.id}`);
  }
  if (x.qa) {
    if (x.qa.ruleSet.appIdentifier !== s.app_identifier) issues.push(`qa.ruleSet is for ${x.qa.ruleSet.appIdentifier}, but the session is ${s.app_identifier}`);
    const eventIds = new Set(x.events.map((e) => e.event.id));
    for (const [i, f] of x.qa.findings.entries()) {
      if (!eventIds.has(f.eventId)) issues.push(`qa.findings[${i}] refers to event ${f.eventId}, which the file does not contain`);
      for (const r of f.relatedEventIds ?? []) if (!eventIds.has(r)) issues.push(`qa.findings[${i}] refers to related event ${r}, which the file does not contain`);
      if (issues.length > 50) break;
    }
  }
  if (issues.length > 0) return { ok: false, code: "inconsistent_export", issues: issues.slice(0, 20) };
  return { ok: true, value: x };
}
