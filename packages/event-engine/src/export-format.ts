/**
 * Export files (spec §6F) and the checks an import runs on them.
 *
 *  - `ga4md.session`: a whole local capture session. Lossless: the session
 *    row, every raw log record (exact text, original ids), the events as
 *    stored with their evidence links, rejected events and diagnostics. The
 *    agent imports it back into SQLite ("reopen locally").
 *  - `ga4md.event`: one event with its evidence lines. Self-contained, for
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

export const SESSION_EXPORT_FORMAT = "ga4md.session";
export const EVENT_EXPORT_FORMAT = "ga4md.event";
/** Bump on any incompatible change to the export files. */
export const EXPORT_FORMAT_VERSION = 1;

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
} as const;

const SESSION_STATUSES = ["starting", "running", "device_disconnected", "restarting", "stopping", "stopped", "failed", "aborted"] as const;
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

const envelope = {
  formatVersion: z.literal(EXPORT_FORMAT_VERSION),
  eventModelVersion: z.literal(EVENT_MODEL_VERSION),
  exportedAt: IsoSchema,
  agentVersion: text(64),
  parserVersions: z.object({ android: text(64), ios: text(64) }).strict(),
  /** null: the file holds the raw device logs exactly as captured. */
  redaction: RedactionInfoSchema.nullable(),
};

export const SessionExportSchema = z
  .object({
    format: z.literal(SESSION_EXPORT_FORMAT),
    ...envelope,
    session: ExportedSessionSchema,
    device: ExportedDeviceSchema.nullable(),
    rawRecords: z.array(ExportedRawRecordSchema).max(IMPORT_LIMITS.rawRecords),
    /** In the order the agent stored them. */
    events: z.array(ExportedEventSchema).max(IMPORT_LIMITS.events),
    rejectedEvents: z.array(ExportedRejectedSchema).max(IMPORT_LIMITS.rejectedEvents),
    diagnostics: z.array(ExportedDiagnosticSchema).max(IMPORT_LIMITS.diagnostics),
  })
  .strict();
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
    format: z.literal(EVENT_EXPORT_FORMAT),
    ...envelope,
    event: NormalizedEventSchema,
    evidence: z.array(EvidenceLineSchema.strict()),
  })
  .strict();
export type EventExport = z.infer<typeof EventExportSchema>;

export interface ExportMeta {
  exportedAt: string;
  agentVersion: string;
  parserVersions: { android: string; ios: string };
}

export function buildEventExport(event: NormalizedEvent, evidence: readonly EvidenceLine[], meta: ExportMeta): EventExport {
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
  if (head.format !== SESSION_EXPORT_FORMAT) {
    const hint = head.format === EVENT_EXPORT_FORMAT ? " (this is a single-event export; only session exports can be imported)" : "";
    return { ok: false, code: "not_a_session_export", issues: [`format is ${JSON.stringify(head.format)}, expected "${SESSION_EXPORT_FORMAT}"${hint}`] };
  }
  if (head.formatVersion !== EXPORT_FORMAT_VERSION) {
    return { ok: false, code: "unsupported_version", issues: [`formatVersion ${JSON.stringify(head.formatVersion)} is not supported (this agent reads ${EXPORT_FORMAT_VERSION})`] };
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
  if (issues.length > 0) return { ok: false, code: "inconsistent_export", issues: issues.slice(0, 20) };
  return { ok: true, value: x };
}
