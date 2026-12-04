/**
 * Session export and import ("reopen locally", spec §6F / Milestone 3).
 *
 * Export reads everything the agent stored for a session. Import treats the
 * file as untrusted: `checkSessionExport` validates shape, versions and every
 * reference inside the file before anything is written, then the whole
 * session goes in inside one transaction (all or nothing).
 *
 * An imported session can never make the agent touch a device: it is stored
 * ended (a file exported mid-capture becomes `aborted`), with no pending
 * log-tag cleanup, and the CaptureManager does not know it.
 */
import {
  ANDROID_PARSER_VERSION,
  buildSessionQa,
  checkSessionExport,
  evaluateEvents,
  summarize,
  EVENT_MODEL_VERSION,
  EXPORT_FORMAT_VERSION,
  EXPORT_FORMAT_VERSION_IOS,
  IOS_PARSER_VERSION,
  isTerminalStatus,
  SESSION_EXPORT_FORMAT,
  type ImportResult,
  type JsonValue,
  type NormalizedEvent,
  type SessionExport,
  type SessionStatus,
} from "@nexus-mobile/event-engine";
import { newId, type Repository, type SessionRow } from "../db/repository.ts";
import { snapshotOf, storedRuleSet } from "./qa.ts";

export class TransferError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(httpStatus: number, code: string, message: string, details?: unknown) {
    super(message);
    this.httpStatus = httpStatus;
    this.code = code;
    this.details = details;
  }
}

export const IMPORTED_SNAPSHOT_REASON = "imported_snapshot_of_active_capture";

export function exportSession(repo: Repository, sessionId: string, meta: { agentVersion: string; now: string }): SessionExport | null {
  const s = repo.getSession(sessionId);
  if (!s) return null;
  const device = repo.getDevice(s.device_id);
  const events = repo.eventsForExport(sessionId);
  // QA findings with the app's current rules, computed now. They hold no captured values (see qa/evaluate.ts).
  const rules = storedRuleSet(repo, s.app_identifier);
  const results = evaluateEvents(events.map((e) => e.event), rules.ruleSet);
  const qa = buildSessionQa(snapshotOf(rules, meta.now), results, summarize(results, events.length));
  const mode = s.capture_mode === "stream" || s.capture_mode === "launch_debug" ? s.capture_mode : null;
  const iosFields: Pick<SessionExport["session"], "capture_mode" | "platform_details"> = {
    ...(mode ? { capture_mode: mode } : {}),
    ...(s.platform_details ? { platform_details: JSON.parse(s.platform_details) as Record<string, JsonValue> } : {}),
  };
  // Milestone 7: written only when the capture was paused (no version bump; see export-format.ts).
  const pauses = repo.pauses(sessionId);
  return {
    format: SESSION_EXPORT_FORMAT,
    // Version 3 only when the session carries its fields: Android exports stay version 2.
    formatVersion: Object.keys(iosFields).length > 0 ? EXPORT_FORMAT_VERSION_IOS : EXPORT_FORMAT_VERSION,
    eventModelVersion: EVENT_MODEL_VERSION,
    exportedAt: meta.now,
    agentVersion: meta.agentVersion,
    parserVersions: { android: ANDROID_PARSER_VERSION, ios: IOS_PARSER_VERSION },
    redaction: null,
    session: {
      id: s.id,
      device_id: s.device_id,
      platform: s.platform as SessionExport["session"]["platform"],
      app_identifier: s.app_identifier,
      app_version: s.app_version,
      app_version_code: s.app_version_code,
      gmp_app_id: s.gmp_app_id,
      android_user: s.android_user === null ? null : Number(s.android_user),
      started_at: s.started_at,
      ended_at: s.ended_at,
      status: s.status,
      end_reason: s.end_reason,
      device_start_epoch_ms: s.device_start_epoch_ms === null ? null : Number(s.device_start_epoch_ms),
      collector_command: JSON.parse(s.collector_command) as string[],
      parser_version: s.parser_version,
      log_tags_before: s.log_tags_before ? (JSON.parse(s.log_tags_before) as Record<string, string>) : null,
      log_tags_after: s.log_tags_after ? (JSON.parse(s.log_tags_after) as Record<string, string>) : null,
      log_tags_restored: s.log_tags_restored === null ? null : Number(s.log_tags_restored) === 1 ? 1 : 0,
      cleanup_pending: Number(s.cleanup_pending) === 1 ? 1 : 0,
      imported_at: s.imported_at ?? null,
      ...iosFields,
      ...(pauses.length > 0 ? { pauses } : {}),
    },
    device: device
      ? {
          id: device.id,
          platform: device.platform as SessionExport["session"]["platform"],
          model: device.model,
          os_version: device.os_version,
          first_seen_at: device.first_seen_at,
          last_seen_at: device.last_seen_at,
        }
      : null,
    rawRecords: repo.allRaw(sessionId).map((r) => ({
      id: Number(r.id),
      seq: Number(r.seq),
      received_at: r.received_at,
      source: r.source,
      raw_text: r.raw_text,
      parse_status: r.parse_status,
    })),
    events,
    rejectedEvents: repo.listRejected(sessionId).map((r) => ({
      id: r.id,
      event_name: r.event_name,
      reason: r.reason,
      app_identifier: r.app_identifier,
      device_timestamp: r.device_timestamp,
      device_epoch_ms: r.device_epoch_ms === null ? null : Number(r.device_epoch_ms),
      received_timestamp: r.received_timestamp,
      parser_version: r.parser_version,
      rawRecordIds: r.evidence.map((e) => e.rawRecordId),
    })),
    diagnostics: repo.listDiagnostics(sessionId).map((d) => ({
      id: d.id,
      source: d.source,
      code: d.code,
      severity: d.severity,
      message: d.message,
      created_at: d.created_at,
      rawRecordIds: d.rawRecordIds,
    })),
    qa,
  };
}

export function importSession(repo: Repository, data: unknown, opts: { copy: boolean; now: string }): Omit<ImportResult, "session"> & { sessionId: string } {
  const check = checkSessionExport(data);
  if (!check.ok) throw new TransferError(400, check.code, `The file is not a valid session export: ${check.issues[0]}`, { issues: check.issues });
  const x = check.value;

  // Ids: keep the file's unless importing a copy.
  const sessionId = opts.copy ? newId("ses") : x.session.id;
  const recordIds = [...x.events.map((e) => e.event.id), ...x.rejectedEvents.map((r) => r.id), ...x.diagnostics.map((d) => d.id)];
  if (!opts.copy) {
    if (repo.sessionExists(sessionId)) {
      throw new TransferError(409, "session_exists", "This session is already in the local history. Open it there, or import the file as a copy.", { sessionId });
    }
    const taken = repo.takenRecordIds(recordIds);
    if (taken.length > 0) {
      throw new TransferError(409, "id_conflict", `${taken.length} event or diagnostic ids in the file are already stored in another session. Import it as a copy.`, {
        ids: taken.slice(0, 10),
      });
    }
  }
  const eventId = new Map(x.events.map((e) => [e.event.id, opts.copy ? newId("evt") : e.event.id]));
  const rejectedId = (id: string) => (opts.copy ? newId("rej") : id);
  const diagId = (id: string) => (opts.copy ? newId("diag") : id);

  const remapRaw = repo.anyRawIdTaken(x.rawRecords.map((r) => r.id));
  const rawId = new Map<number, number>();
  const mapRaw = (id: number) => {
    const v = rawId.get(id);
    // checkSessionExport guarantees every reference is in the file.
    if (v === undefined) throw new TransferError(400, "inconsistent_export", `raw record ${id} is referenced but not in the file`);
    return v;
  };

  const terminal = isTerminalStatus(x.session.status);
  const status: SessionStatus = terminal ? x.session.status : "aborted";
  const s = x.session;
  const row: SessionRow = {
    id: sessionId,
    device_id: s.device_id,
    platform: s.platform,
    app_identifier: s.app_identifier,
    app_version: s.app_version,
    app_version_code: s.app_version_code,
    gmp_app_id: s.gmp_app_id,
    android_user: s.android_user,
    started_at: s.started_at,
    ended_at: terminal ? s.ended_at : (s.ended_at ?? x.exportedAt),
    status,
    end_reason: terminal ? s.end_reason : IMPORTED_SNAPSHOT_REASON,
    device_start_epoch_ms: s.device_start_epoch_ms,
    collector_command: JSON.stringify(s.collector_command),
    parser_version: s.parser_version,
    log_tags_before: s.log_tags_before ? JSON.stringify(s.log_tags_before) : null,
    log_tags_after: s.log_tags_after ? JSON.stringify(s.log_tags_after) : null,
    log_tags_restored: s.log_tags_restored,
    // Never: a pending cleanup makes the agent run adb against the device at startup.
    cleanup_pending: 0,
    imported_at: opts.now,
    capture_mode: s.capture_mode ?? null,
    platform_details: s.platform_details ? JSON.stringify(s.platform_details) : null,
  };

  repo.transaction(() => {
    repo.insertDeviceIfAbsent(
      x.device ?? { id: s.device_id, platform: s.platform, model: null, os_version: null, first_seen_at: s.started_at, last_seen_at: s.ended_at ?? s.started_at },
    );
    repo.insertImportedSession(row);
    // A pause still open in a file exported mid-capture is closed where the imported session ends.
    if (s.pauses?.length) repo.insertPauses(sessionId, s.pauses, row.ended_at ?? opts.now);
    for (const r of x.rawRecords) rawId.set(r.id, repo.insertImportedRaw(sessionId, { ...r, id: remapRaw ? null : r.id }));
    for (const e of x.events) {
      const ev: NormalizedEvent = {
        ...e.event,
        id: eventId.get(e.event.id) as string,
        sessionId,
        capture: {
          ...e.event.capture,
          rawRecordIds: e.event.capture.rawRecordIds.map(mapRaw),
          ...(e.event.capture.typedFromRawRecordIds ? { typedFromRawRecordIds: e.event.capture.typedFromRawRecordIds.map(mapRaw) } : {}),
        },
      };
      repo.insertImportedEvent(ev, e.typesUpgraded, e.evidence.map((l) => ({ rawRecordId: mapRaw(l.rawRecordId), role: l.role })));
    }
    for (const r of x.rejectedEvents) {
      repo.insertRejected({
        id: rejectedId(r.id),
        sessionId,
        eventName: r.event_name,
        reason: r.reason,
        appId: r.app_identifier,
        deviceIso: r.device_timestamp,
        deviceEpochMs: r.device_epoch_ms,
        receivedAt: r.received_timestamp,
        parserVersion: r.parser_version,
        rawIds: r.rawRecordIds.map(mapRaw),
      });
    }
    for (const d of x.diagnostics) {
      repo.insertImportedDiagnostic({
        id: diagId(d.id),
        sessionId,
        source: d.source,
        code: d.code,
        severity: d.severity,
        message: d.message,
        at: d.created_at,
        rawIds: d.rawRecordIds.map(mapRaw),
      });
    }
  });

  return {
    sessionId,
    imported: { rawRecords: x.rawRecords.length, events: x.events.length, rejectedEvents: x.rejectedEvents.length, diagnostics: x.diagnostics.length },
    copy: opts.copy,
    rawIdsRemapped: remapRaw,
    statusChanged: terminal ? null : { from: x.session.status, to: status },
    redacted: x.redaction !== null,
    // Validated by checkSessionExport, not stored: findings are recomputed with this machine's rules.
    qaInFile: x.qa ? { findings: x.qa.findings.length, engineVersion: x.qa.engineVersion, ruleSetRevision: x.qa.ruleSetRevision } : null,
  };
}
