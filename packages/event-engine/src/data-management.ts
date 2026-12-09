/**
 * Local data management (Milestone 6): bulk session deletion, "delete all
 * local data", and retention settings with a preview. Shared by the agent and
 * the browser.
 */
import { z } from "zod";

/**
 * Retention limits. Every limit is optional; `enabled` only controls the
 * automatic runs (at agent start and every hour). "Run now" applies the saved
 * limits whether or not automatic runs are enabled.
 *
 * - maxAgeDays: delete sessions older than this (age from the import time for
 *   imported sessions, else from the capture start).
 * - maxSessions: keep at most this many sessions, newest first.
 * - maxDataMiB: keep the newest sessions whose stored capture data (raw line
 *   text + normalized event JSON + diagnostic messages) fits in this many MiB.
 *   This is not the database file size: SQLite reuses freed pages but does not
 *   shrink the file until it is compacted.
 *
 * A session that is capturing is never deleted, whatever the limits say.
 */
export const RetentionSettingsSchema = z
  .object({
    enabled: z.boolean(),
    maxAgeDays: z.number().int().min(1).max(3650).nullable(),
    maxSessions: z.number().int().min(1).max(100_000).nullable(),
    maxDataMiB: z.number().int().min(1).max(1_000_000).nullable(),
  })
  .strict();
export type RetentionSettings = z.infer<typeof RetentionSettingsSchema>;

export const DEFAULT_RETENTION: RetentionSettings = { enabled: false, maxAgeDays: null, maxSessions: null, maxDataMiB: null };
export const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

export const RetentionReasonSchema = z.enum(["age", "count", "size"]);
export type RetentionReason = z.infer<typeof RetentionReasonSchema>;

export const RetentionCandidateSchema = z.object({
  sessionId: z.string(),
  startedAt: z.string(),
  importedAt: z.string().nullable(),
  deviceId: z.string(),
  appIdentifier: z.string(),
  platform: z.string(),
  status: z.string(),
  events: z.number().int(),
  rawLines: z.number().int(),
  dataBytes: z.number().int(),
  reasons: z.array(RetentionReasonSchema),
});
export type RetentionCandidate = z.infer<typeof RetentionCandidateSchema>;

export const RetentionPreviewSchema = z.object({
  settings: RetentionSettingsSchema,
  evaluatedAt: z.string(),
  /** Sessions a run with these settings deletes now, oldest first. */
  candidates: z.array(RetentionCandidateSchema),
  /** Active sessions a limit matched: kept because they are capturing. */
  skippedActive: z.array(RetentionCandidateSchema),
  /** Milestone 12: sessions a limit matched that are kept because they are a saved run or hold saved events. */
  skippedSaved: z.array(RetentionCandidateSchema).optional(),
  totals: z.object({
    sessions: z.number().int(),
    keptSessions: z.number().int(),
    dataBytes: z.number().int(),
    deleteDataBytes: z.number().int(),
    deleteEvents: z.number().int(),
    deleteRawLines: z.number().int(),
  }),
  databaseFileBytes: z.number().int().nullable(),
});
export type RetentionPreview = z.infer<typeof RetentionPreviewSchema>;

export const RetentionRunSchema = z.object({
  id: z.number().int(),
  ranAt: z.string(),
  trigger: z.enum(["startup", "timer", "manual"]),
  settings: RetentionSettingsSchema,
  deletedSessions: z.number().int(),
  deletedEvents: z.number().int(),
  deletedRawLines: z.number().int(),
  skippedActive: z.number().int(),
  /** Milestone 12. Absent from older agents. */
  skippedSaved: z.number().int().optional(),
  bytesFreed: z.number().int(),
  sessionIds: z.array(z.string()),
});
export type RetentionRun = z.infer<typeof RetentionRunSchema>;
export const RetentionRunResponseSchema = z.object({ run: RetentionRunSchema });

export const RetentionStateSchema = z.object({
  settings: RetentionSettingsSchema,
  updatedAt: z.string().nullable(),
  lastRun: RetentionRunSchema.nullable(),
  intervalMs: z.number().int(),
});
export type RetentionState = z.infer<typeof RetentionStateSchema>;

export const RetentionPreviewBodySchema = z.object({ settings: RetentionSettingsSchema.optional() }).strict();
/** `expectedIds`: the candidates the user saw. If the run would delete anything else, it is refused (409 retention_preview_changed). */
export const RetentionRunBodySchema = z.object({ expectedIds: z.array(z.string().max(128)).max(100_000) }).strict();

/** `includeSaved` (Milestone 12): also delete sessions that are saved runs or hold saved events; without it they are refused (409 session_saved). */
export const DeleteSessionsBodySchema = z.object({ ids: z.array(z.string().min(1).max(128)).min(1).max(1000), includeSaved: z.boolean().default(false) }).strict();
export const DeleteSessionsResultSchema = z.object({ deleted: z.number().int(), ids: z.array(z.string()) });
export type DeleteSessionsResult = z.infer<typeof DeleteSessionsResultSchema>;

/** Must literally say what it deletes: the UI makes the user type or tick it. */
export const DeleteAllBodySchema = z
  .object({
    confirm: z.literal("delete all local data"),
    includeRuleSets: z.boolean().default(false),
    includeLogs: z.boolean().default(false),
  })
  .strict();
export const DeleteAllResultSchema = z.object({
  deletedSessions: z.number().int(),
  deletedRuleSets: z.number().int(),
  /** Milestone 17: sequences, removed together with the rule sets. Absent from older agents. */
  deletedSequences: z.number().int().optional(),
  deletedLogFiles: z.number().int(),
  /** Pre-migration database backups removed (they are copies of the captured data). */
  deletedBackups: z.number().int(),
  databaseFileBytes: z.number().int().nullable(),
});
export type DeleteAllResult = z.infer<typeof DeleteAllResultSchema>;

/** Sent over the WebSocket after sessions are deleted, so open pages drop them. */
export const SessionsDeletedSchema = z.object({
  ids: z.array(z.string()),
  all: z.boolean(),
  trigger: z.enum(["user", "bulk", "retention", "delete_all"]),
});
export type SessionsDeleted = z.infer<typeof SessionsDeletedSchema>;

/** `GET /api/agent`: where this agent keeps its files (the Settings page shows them). */
export const AgentInfoSchema = z.object({
  version: z.string(),
  startedAt: z.string(),
  pid: z.number().int(),
  dataDir: z.string().nullable(),
  dbPath: z.string().nullable(),
  logPath: z.string().nullable(),
  tokenPath: z.string().nullable(),
  schemaVersion: z.number().int().nullable(),
  recoveredSessions: z.array(
    z.object({ sessionId: z.string(), deviceId: z.string(), platform: z.string(), previousStatus: z.string(), endedAt: z.string(), endReason: z.string() }),
  ),
});
export type AgentInfo = z.infer<typeof AgentInfoSchema>;

/** One session as retention sees it. */
export interface RetentionInput {
  sessionId: string;
  startedAt: string;
  importedAt: string | null;
  deviceId: string;
  appIdentifier: string;
  platform: string;
  status: string;
  events: number;
  rawLines: number;
  dataBytes: number;
  active: boolean;
  /** A saved run, or holds saved events (Milestone 12): kept like an active session. */
  saved?: boolean;
}

/**
 * The retention decision, pure and deterministic: the same input gives the
 * same candidates, which is what makes the preview equal what a run deletes.
 *
 * Sessions are walked newest first (by import time, else start time; ties by
 * id). Active and saved sessions are always kept and count towards the count
 * and size limits. A non-active session is deleted when it is older than maxAgeDays,
 * when maxSessions newer sessions are already kept, or when keeping it would
 * take the kept data over maxDataMiB (and then every older session too).
 */
export function planRetention(input: readonly RetentionInput[], settings: RetentionSettings, now: Date): Omit<RetentionPreview, "databaseFileBytes"> {
  const at = (s: RetentionInput) => Date.parse(s.importedAt ?? s.startedAt);
  const sorted = [...input].sort((a, b) => at(b) - at(a) || (a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0));
  const ageLimit = settings.maxAgeDays === null ? null : now.getTime() - settings.maxAgeDays * 86_400_000;
  const byteLimit = settings.maxDataMiB === null ? null : settings.maxDataMiB * 1024 * 1024;
  let keptCount = 0;
  let keptBytes = 0;
  // Once the size limit is reached, every older session is over it too (newest are kept, not the ones that happen to fit).
  let sizeReached = false;
  const candidates: RetentionCandidate[] = [];
  const skippedActive: RetentionCandidate[] = [];
  const skippedSaved: RetentionCandidate[] = [];
  for (const s of sorted) {
    const reasons: RetentionReason[] = [];
    if (ageLimit !== null && at(s) < ageLimit) reasons.push("age");
    if (settings.maxSessions !== null && keptCount >= settings.maxSessions) reasons.push("count");
    if (byteLimit !== null && (sizeReached || keptBytes + s.dataBytes > byteLimit)) {
      reasons.push("size");
      sizeReached = true;
    }
    const { active: _active, saved: _saved, ...rest } = s;
    if (reasons.length > 0 && !s.active && !s.saved) {
      candidates.push({ ...rest, reasons });
      continue;
    }
    if (reasons.length > 0) (s.active ? skippedActive : skippedSaved).push({ ...rest, reasons });
    keptCount++;
    keptBytes += s.dataBytes;
  }
  candidates.reverse();
  return {
    settings,
    evaluatedAt: now.toISOString(),
    candidates,
    skippedActive,
    skippedSaved,
    totals: {
      sessions: input.length,
      keptSessions: keptCount,
      dataBytes: input.reduce((a, s) => a + s.dataBytes, 0),
      deleteDataBytes: candidates.reduce((a, s) => a + s.dataBytes, 0),
      deleteEvents: candidates.reduce((a, s) => a + s.events, 0),
      deleteRawLines: candidates.reduce((a, s) => a + s.rawLines, 0),
    },
  };
}

/** True when no limit is set: a run cannot delete anything. */
export const retentionHasLimits = (s: RetentionSettings) => s.maxAgeDays !== null || s.maxSessions !== null || s.maxDataMiB !== null;
