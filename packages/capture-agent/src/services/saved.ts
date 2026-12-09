/**
 * Saved events and saved runs (Milestone 12).
 *
 * - Saving an event is a bookmark on the stored row.
 * - Saving a run names a finished session and freezes its QA findings with the
 *   app's current rules (the session export's `qa` section), so comparisons do
 *   not move when the rules change later.
 * - A comparison reads both sessions' stored events, frozen findings and app
 *   versions, and the app's current volatile list (Milestone 13), and runs the
 *   shared `compareRuns`.
 */
import {
  buildSessionQa,
  compareRuns,
  comparisonVolatile,
  evaluateEvents,
  SessionQaSchema,
  summarize,
  type AgentNotification,
  type AppVersion,
  type MatchMode,
  type RunComparison,
  type SavedRun,
  type SessionQa,
} from "@nexus-mobile/event-engine";
import { newId, type Repository, type SavedRunRow } from "../db/repository.ts";
import { nullLogger, type Logger } from "../runtime/logger.ts";
import { CaptureError } from "./android-capture.ts";
import { snapshotOf, storedRuleSet } from "./qa.ts";

export interface SavedDeps {
  repo: Repository;
  isSessionActive: (sessionId: string) => boolean;
  logger?: Logger;
  now?: () => Date;
  /** Milestone 15: `saved.changed` goes to every open page. */
  notify?: (n: AgentNotification) => void;
}

function frozenQa(row: SavedRunRow): SessionQa {
  const parsed = SessionQaSchema.safeParse(JSON.parse(row.qa_json));
  // Validated on every read: a row edited by hand must not reach a comparison.
  if (!parsed.success) throw new CaptureError("stored_run_invalid", 500, `the frozen QA of run ${row.id} is not valid`);
  return parsed.data;
}

export function runView(row: SavedRunRow): SavedRun {
  const qa = frozenQa(row);
  return {
    id: row.id,
    name: row.name,
    savedAt: row.saved_at,
    isBaseline: Number(row.is_baseline) === 1,
    appIdentifier: row.app_identifier,
    sessionId: row.capture_session_id,
    qa: { engineVersion: qa.engineVersion, computedAt: qa.computedAt, ruleSetRevision: qa.ruleSetRevision, summary: qa.summary },
  };
}

const allEvents = (repo: Repository, sessionId: string) => repo.listEvents(sessionId, { limit: Math.max(repo.countEvents(sessionId), 1), offset: 0, order: "asc" });

export class SavedService {
  private readonly d: SavedDeps;
  private readonly log: Logger;

  constructor(deps: SavedDeps) {
    this.d = deps;
    this.log = deps.logger ?? nullLogger;
  }

  private now() {
    return (this.d.now ?? (() => new Date()))().toISOString();
  }

  /** Milestone 15: once per request that changed something saved. */
  private announce() {
    this.d.notify?.({ type: "saved.changed", payload: this.d.repo.savedTotals() });
  }

  private versionOf(sessionId: string): AppVersion {
    const s = this.d.repo.getSession(sessionId);
    return { version: s?.app_version ?? null, versionCode: s?.app_version_code ?? null };
  }

  // --- events -------------------------------------------------------------------

  saveEvent(eventId: string): { eventId: string; savedAt: string } {
    if (!this.d.repo.eventExists(eventId)) throw new CaptureError("not_found", 404, "no such event");
    const before = this.d.repo.eventSavedAt(eventId);
    const savedAt = this.d.repo.saveEvent(eventId, this.now());
    if (!before) {
      this.log.info("saved.event_changed", { saved: true });
      this.announce();
    }
    return { eventId, savedAt };
  }

  unsaveEvent(eventId: string) {
    if (!this.d.repo.unsaveEvent(eventId)) throw new CaptureError("not_found", 404, "this event is not saved");
    this.log.info("saved.event_changed", { saved: false });
    this.announce();
  }

  // --- runs ---------------------------------------------------------------------

  createRun(sessionId: string, name: string): SavedRun {
    const session = this.d.repo.getSession(sessionId);
    if (!session) throw new CaptureError("not_found", 404, "no such session");
    if (this.d.isSessionActive(sessionId)) throw new CaptureError("session_active", 409, "stop the capture before saving it as a run");
    const existing = this.d.repo.savedRunForSession(sessionId);
    if (existing) throw new CaptureError("already_saved", 409, `this session is already saved as the run "${existing.name}"`, { runId: existing.id });
    const now = this.now();
    const rules = storedRuleSet(this.d.repo, session.app_identifier);
    const events = allEvents(this.d.repo, sessionId);
    const results = evaluateEvents(events, rules.ruleSet);
    const qa = buildSessionQa(snapshotOf(rules, now), results, summarize(results, events.length));
    const id = newId("run");
    this.d.repo.insertSavedRun({ id, capture_session_id: sessionId, app_identifier: session.app_identifier, name, saved_at: now, qa_json: JSON.stringify(qa) });
    this.log.info("saved.run_changed", { action: "created" });
    this.announce();
    return this.run(id);
  }

  /** Milestone 18: the run's frozen QA, for the report. */
  findings(id: string): { run: SavedRun; qa: SessionQa } {
    const row = this.d.repo.getSavedRun(id);
    if (!row) throw new CaptureError("not_found", 404, "no such saved run");
    return { run: runView(row), qa: frozenQa(row) };
  }

  run(id: string): SavedRun {
    const row = this.d.repo.getSavedRun(id);
    if (!row) throw new CaptureError("not_found", 404, "no such saved run");
    return runView(row);
  }

  updateRun(id: string, body: { name?: string; baseline?: boolean }): SavedRun {
    const row = this.d.repo.getSavedRun(id);
    if (!row) throw new CaptureError("not_found", 404, "no such saved run");
    let changed = false;
    if (body.name !== undefined && body.name !== row.name) {
      this.d.repo.renameSavedRun(id, body.name);
      this.log.info("saved.run_changed", { action: "renamed" });
      changed = true;
    }
    if (body.baseline !== undefined && body.baseline !== (Number(row.is_baseline) === 1)) {
      this.d.repo.setBaseline(id, body.baseline);
      this.log.info("saved.run_changed", { action: body.baseline ? "baseline_set" : "baseline_cleared" });
      changed = true;
    }
    // A rename and a baseline change in one request: one message.
    if (changed) this.announce();
    return this.run(id);
  }

  deleteRun(id: string) {
    if (!this.d.repo.deleteSavedRun(id)) throw new CaptureError("not_found", 404, "no such saved run");
    this.log.info("saved.run_changed", { action: "deleted" });
    this.announce();
  }

  compare(id: string, againstId: string, opts: { volatile: "ignore" | "include"; match: MatchMode }): { run: SavedRun; baseline: SavedRun; comparison: RunComparison } {
    const runRow = this.d.repo.getSavedRun(id);
    const baseRow = this.d.repo.getSavedRun(againstId);
    if (!runRow || !baseRow) throw new CaptureError("not_found", 404, "no such saved run");
    if (runRow.app_identifier !== baseRow.app_identifier) {
      throw new CaptureError("different_apps", 400, `the runs are for different apps (${runRow.app_identifier}, ${baseRow.app_identifier})`);
    }
    // The app's current volatile list (not frozen: comparisons are computed on read and never stored).
    const rules = storedRuleSet(this.d.repo, runRow.app_identifier);
    const comparison = compareRuns(
      { events: allEvents(this.d.repo, baseRow.capture_session_id), findings: frozenQa(baseRow).findings, app: this.versionOf(baseRow.capture_session_id) },
      { events: allEvents(this.d.repo, runRow.capture_session_id), findings: frozenQa(runRow).findings, app: this.versionOf(runRow.capture_session_id) },
      { volatile: opts.volatile, match: opts.match, appVolatile: { names: comparisonVolatile(rules.ruleSet), ruleSetRevision: rules.revision } },
    );
    return { run: runView(runRow), baseline: runView(baseRow), comparison };
  }
}
