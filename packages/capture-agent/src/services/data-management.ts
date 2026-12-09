/**
 * Session deletion and retention (Milestone 6).
 *
 * - A session that is capturing is never deleted: bulk delete refuses it,
 *   retention skips it, delete-all refuses while any capture runs.
 * - Milestone 12: a session that is a saved run or holds saved events is kept
 *   by retention, and a delete refuses it (409 session_saved) unless the
 *   request says includeSaved. Delete-all removes everything.
 * - The retention preview and a run use the same pure planner over the same
 *   rows; a manual run carries the ids the user saw and is refused if the plan
 *   changed since (409 retention_preview_changed).
 * - Retention runs at agent start and every hour when enabled; every run is
 *   logged with counts and recorded in retention_runs.
 */
import { existsSync, readdirSync, rmSync, statSync, truncateSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_RETENTION,
  planRetention,
  RETENTION_INTERVAL_MS,
  RetentionSettingsSchema,
  type AgentNotification,
  type DeleteAllResult,
  type RetentionPreview,
  type RetentionRun,
  type RetentionSettings,
  type RetentionState,
} from "@nexus-mobile/event-engine";
import type { Repository } from "../db/repository.ts";
import { nullLogger, type Logger } from "../runtime/logger.ts";
import { CaptureError } from "./android-capture.ts";

export const RETENTION_KEY = "retention";

export interface DataManagerDeps {
  repo: Repository;
  /** Is this session capturing right now? */
  isSessionActive: (sessionId: string) => boolean;
  hasActiveCaptures: () => boolean;
  dbPath?: string | null;
  logDir?: string | null;
  /** Pre-migration database copies (they hold captured data, so delete-all removes them). */
  backupDir?: string | null;
  logger?: Logger;
  notify?: (n: AgentNotification) => void;
  now?: () => Date;
}

export class DataManager {
  private readonly d: DataManagerDeps;
  private readonly log: Logger;
  private timer: NodeJS.Timeout | null = null;

  constructor(deps: DataManagerDeps) {
    this.d = deps;
    this.log = deps.logger ?? nullLogger;
  }

  private now() {
    return (this.d.now ?? (() => new Date()))();
  }

  // --- settings ---------------------------------------------------------------

  retentionSettings(): { settings: RetentionSettings; updatedAt: string | null } {
    const row = this.d.repo.getSetting(RETENTION_KEY);
    if (!row) return { settings: DEFAULT_RETENTION, updatedAt: null };
    const parsed = RetentionSettingsSchema.safeParse(JSON.parse(row.json));
    // A row that no longer validates (edited by hand): fall back to "off" rather than deleting by a guess.
    return parsed.success ? { settings: parsed.data, updatedAt: row.updated_at } : { settings: DEFAULT_RETENTION, updatedAt: row.updated_at };
  }

  retentionState(): RetentionState {
    const { settings, updatedAt } = this.retentionSettings();
    return { settings, updatedAt, lastRun: this.lastRun(), intervalMs: RETENTION_INTERVAL_MS };
  }

  saveRetentionSettings(settings: RetentionSettings): RetentionState {
    this.d.repo.putSetting(RETENTION_KEY, JSON.stringify(settings), this.now().toISOString());
    this.log.info("settings.updated", { key: RETENTION_KEY });
    return this.retentionState();
  }

  // --- retention --------------------------------------------------------------

  preview(settings: RetentionSettings = this.retentionSettings().settings): RetentionPreview {
    const rows = this.d.repo.retentionRows().map((r) => ({
      sessionId: r.id,
      startedAt: r.started_at,
      importedAt: r.imported_at,
      deviceId: r.device_id,
      appIdentifier: r.app_identifier,
      platform: r.platform,
      status: r.status,
      events: r.events,
      rawLines: r.raw_lines,
      dataBytes: r.data_bytes,
      active: this.d.isSessionActive(r.id),
      saved: r.saved,
    }));
    return { ...planRetention(rows, settings, this.now()), databaseFileBytes: this.fileBytes() };
  }

  /**
   * Deletes what the saved settings select now. `expectedIds` (manual runs):
   * the candidates the user previewed; any difference refuses the run.
   */
  run(trigger: RetentionRun["trigger"], expectedIds?: readonly string[]): RetentionRun {
    const { settings } = this.retentionSettings();
    const plan = this.preview(settings);
    const ids = plan.candidates.map((c) => c.sessionId);
    if (expectedIds) {
      const same = ids.length === expectedIds.length && [...ids].sort().join("\n") === [...expectedIds].sort().join("\n");
      if (!same) {
        throw new CaptureError("retention_preview_changed", 409, "what retention would delete changed since the preview (a capture started or ended, or sessions were added or deleted). Review the new preview.", { preview: plan });
      }
    }
    // Checked again at the moment of deletion: never a capturing or saved session, whatever the plan says.
    const saved = new Set(this.d.repo.savedInSessions(ids).map((s) => s.sessionId));
    const deletable = ids.filter((id) => !this.d.isSessionActive(id) && !saved.has(id));
    const deleted = deletable.length > 0 ? this.d.repo.deleteSessions(deletable) : 0;
    if (deleted > 0) this.d.repo.checkpoint();
    const byId = new Map(plan.candidates.map((c) => [c.sessionId, c]));
    const sum = (k: "events" | "rawLines" | "dataBytes") => deletable.reduce((a, id) => a + (byId.get(id)?.[k] ?? 0), 0);
    const ranAt = this.now().toISOString();
    const rec = {
      ranAt, trigger, settingsJson: JSON.stringify(settings), deletedSessions: deleted, deletedEvents: sum("events"), deletedRawLines: sum("rawLines"),
      skippedActive: plan.skippedActive.length, skippedSaved: plan.skippedSaved?.length ?? 0, bytesFreed: sum("dataBytes"), sessionIds: deletable,
    };
    const id = this.d.repo.insertRetentionRun(rec);
    this.log.info("retention.run", {
      trigger, enabled: settings.enabled, deletedSessions: rec.deletedSessions, deletedEvents: rec.deletedEvents, deletedRawLines: rec.deletedRawLines,
      skippedActive: rec.skippedActive, skippedSaved: rec.skippedSaved, bytesFreed: rec.bytesFreed,
    });
    if (deleted > 0) this.d.notify?.({ type: "sessions.deleted", payload: { ids: deletable, all: false, trigger: "retention" } });
    return {
      id, ranAt, trigger, settings, deletedSessions: rec.deletedSessions, deletedEvents: rec.deletedEvents, deletedRawLines: rec.deletedRawLines,
      skippedActive: rec.skippedActive, skippedSaved: rec.skippedSaved, bytesFreed: rec.bytesFreed, sessionIds: deletable,
    };
  }

  /** Automatic run (startup, timer): only when enabled. Never throws. */
  runAutomatic(trigger: "startup" | "timer"): RetentionRun | null {
    try {
      if (!this.retentionSettings().settings.enabled) return null;
      return this.run(trigger);
    } catch (e) {
      this.log.error("retention.failed", { trigger, message: e instanceof Error ? e.message : String(e) });
      return null;
    }
  }

  startTimer(intervalMs = RETENTION_INTERVAL_MS) {
    this.stopTimer();
    this.timer = setInterval(() => this.runAutomatic("timer"), intervalMs);
    this.timer.unref();
  }

  stopTimer() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  lastRun(): RetentionRun | null {
    const r = this.d.repo.lastRetentionRun();
    if (!r) return null;
    const settings = RetentionSettingsSchema.safeParse(JSON.parse(String(r.settings_json)));
    return {
      id: Number(r.id),
      ranAt: String(r.ran_at),
      trigger: String(r.trigger) as RetentionRun["trigger"],
      settings: settings.success ? settings.data : DEFAULT_RETENTION,
      deletedSessions: Number(r.deleted_sessions),
      deletedEvents: Number(r.deleted_events),
      deletedRawLines: Number(r.deleted_raw_lines),
      skippedActive: Number(r.skipped_active),
      skippedSaved: Number(r.skipped_saved ?? 0),
      bytesFreed: Number(r.bytes_freed),
      sessionIds: JSON.parse(String(r.session_ids_json)) as string[],
    };
  }

  // --- deletion ---------------------------------------------------------------

  /**
   * All or nothing: refused (409 session_active) if any of them is capturing, 404 if any does not exist,
   * 409 session_saved if any is a saved run or holds saved events and `includeSaved` is not set.
   */
  deleteSessions(ids: readonly string[], opts: { includeSaved?: boolean } = {}): { deleted: number; ids: string[] } {
    const unique = [...new Set(ids)];
    const active = unique.filter((id) => this.d.isSessionActive(id));
    if (active.length > 0) throw new CaptureError("session_active", 409, "stop the capture before deleting its session; nothing was deleted", { activeSessionIds: active });
    const existing = new Set(this.d.repo.existingSessionIds(unique));
    const missing = unique.filter((id) => !existing.has(id));
    if (missing.length > 0) throw new CaptureError("not_found", 404, "some sessions do not exist; nothing was deleted", { missingSessionIds: missing });
    const saved = this.d.repo.savedInSessions(unique);
    if (!opts.includeSaved) {
      if (saved.length > 0) {
        throw new CaptureError("session_saved", 409, "some sessions are saved runs or hold saved events; confirm to delete them with what is saved in them. Nothing was deleted", { saved });
      }
    }
    const deleted = this.d.repo.deleteSessions(unique);
    this.d.repo.checkpoint();
    this.log.info("sessions.deleted", { count: deleted, trigger: unique.length === 1 ? "user" : "bulk" });
    this.d.notify?.({ type: "sessions.deleted", payload: { ids: unique, all: false, trigger: unique.length === 1 ? "user" : "bulk" } });
    // Milestone 15: saved runs and saved events went with them.
    if (saved.length > 0) this.d.notify?.({ type: "saved.changed", payload: this.d.repo.savedTotals() });
    return { deleted, ids: unique };
  }

  /**
   * Every capture, device and retention record, the pre-migration database
   * backups (copies of the same data), then a compaction. Rule sets and log
   * files only when asked.
   */
  deleteAll(opts: { includeRuleSets: boolean; includeLogs: boolean }): DeleteAllResult {
    if (this.d.hasActiveCaptures()) throw new CaptureError("captures_running", 409, "stop every capture before deleting all local data; nothing was deleted");
    const savedBefore = this.d.repo.savedTotals();
    const sequenceApps = opts.includeRuleSets ? [...new Set(this.d.repo.listSequenceRows().map((x) => x.app_identifier))] : [];
    const r = this.d.repo.deleteAllCapturedData({ ruleSets: opts.includeRuleSets });
    this.d.repo.vacuum();
    let logs = 0;
    if (opts.includeLogs && this.d.logDir && existsSync(this.d.logDir)) {
      for (const f of readdirSync(this.d.logDir)) {
        if (!/^(agent\.log(\.\d+)?|launchd\.log|console\.log)$/.test(f)) continue;
        const p = join(this.d.logDir, f);
        // The live files are emptied (the logger, launchd and nexus-mobile start keep them open); rotated ones are removed.
        if (!/\.\d+$/.test(f)) truncateSync(p, 0);
        else rmSync(p, { force: true });
        logs++;
      }
    }
    let backups = 0;
    if (this.d.backupDir && existsSync(this.d.backupDir)) {
      for (const f of readdirSync(this.d.backupDir)) {
        if (!/^agent-v\d+-[0-9TZ-]+\.sqlite$/.test(f)) continue;
        rmSync(join(this.d.backupDir, f), { force: true });
        backups++;
      }
    }
    this.log.warn("data.deleted_all", { sessions: r.sessions, ruleSets: r.ruleSets, sequences: r.sequences, logs, backups });
    this.d.notify?.({ type: "sessions.deleted", payload: { ids: [], all: true, trigger: "delete_all" } });
    if (savedBefore.events > 0 || savedBefore.runs > 0) this.d.notify?.({ type: "saved.changed", payload: this.d.repo.savedTotals() });
    for (const appIdentifier of sequenceApps) this.d.notify?.({ type: "sequences.changed", payload: { appIdentifier } });
    return { deletedSessions: r.sessions, deletedRuleSets: r.ruleSets, deletedSequences: r.sequences, deletedLogFiles: logs, deletedBackups: backups, databaseFileBytes: this.fileBytes() };
  }

  private fileBytes(): number | null {
    const p = this.d.dbPath;
    if (!p || !existsSync(p)) return null;
    return statSync(p).size + (existsSync(`${p}-wal`) ? statSync(`${p}-wal`).size : 0);
  }
}
