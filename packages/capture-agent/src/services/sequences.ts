/**
 * Sequences (Milestone 17): stored `nexus-mobile.sequence` documents, one app
 * each, and tests of a stored session against one of them.
 *
 * - Every write is checked with the shared `checkSequence`; every read checks
 *   the stored JSON again, so a row edited by hand never reaches the engine.
 * - Updates are compare-and-set on the revision (409 `sequence_changed`), as
 *   rule sets are.
 * - A test reads the session's stored events and runs the shared
 *   `evaluateSequence`; nothing is stored. A session still capturing is tested
 *   `open`: the last attempt's unreached steps are waiting, not missing.
 */
import {
  checkSequence,
  evaluateSequence,
  SequenceWindowError,
  type AgentNotification,
  type Sequence,
  type SequenceTestResponse,
  type StoredSequence,
} from "@nexus-mobile/event-engine";
import { newId, type Repository, type SequenceRow } from "../db/repository.ts";
import { nullLogger, type Logger } from "../runtime/logger.ts";
import { CaptureError } from "./android-capture.ts";

export interface SequenceDeps {
  repo: Repository;
  isSessionActive: (sessionId: string) => boolean;
  logger?: Logger;
  now?: () => Date;
  notify?: (n: AgentNotification) => void;
}

function stored(row: SequenceRow): StoredSequence {
  const c = checkSequence(JSON.parse(row.json) as unknown);
  if (!c.ok) throw new CaptureError("stored_sequence_invalid", 500, `the stored sequence ${row.id} is not valid: ${c.issues[0]}`);
  return { id: row.id, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at, sequence: c.value };
}

function parse(data: unknown): Sequence {
  const c = checkSequence(data);
  if (!c.ok) throw new CaptureError(c.code, 400, `The sequence is not valid: ${c.issues[0]}`, { issues: c.issues });
  return c.value;
}

export class SequenceService {
  private readonly d: SequenceDeps;
  private readonly log: Logger;

  constructor(deps: SequenceDeps) {
    this.d = deps;
    this.log = deps.logger ?? nullLogger;
  }

  private now() {
    return (this.d.now ?? (() => new Date()))().toISOString();
  }

  private announce(appIdentifier: string) {
    this.d.notify?.({ type: "sequences.changed", payload: { appIdentifier } });
  }

  list(appIdentifier?: string): StoredSequence[] {
    return this.d.repo.listSequenceRows(appIdentifier).map(stored);
  }

  get(id: string): StoredSequence {
    const row = this.d.repo.getSequenceRow(id);
    if (!row) throw new CaptureError("not_found", 404, "no such sequence");
    return stored(row);
  }

  create(data: unknown): StoredSequence {
    const s = parse(data);
    const now = this.now();
    const id = newId("seq");
    if (!this.d.repo.insertSequence({ id, app_identifier: s.appIdentifier, name: s.name, json: JSON.stringify(s), created_at: now, updated_at: now })) {
      throw new CaptureError("name_taken", 409, `${s.appIdentifier} already has a sequence named "${s.name}"`);
    }
    this.log.info("sequence.changed", { action: "created" });
    this.announce(s.appIdentifier);
    return this.get(id);
  }

  update(id: string, data: unknown, baseRevision: number): StoredSequence {
    const current = this.get(id);
    const s = parse(data);
    if (s.appIdentifier !== current.sequence.appIdentifier) {
      throw new CaptureError("app_mismatch", 400, `This sequence is for ${current.sequence.appIdentifier}, not ${s.appIdentifier}.`);
    }
    const r = this.d.repo.updateSequence(id, s.name, JSON.stringify(s), baseRevision, this.now());
    if (r === "missing") throw new CaptureError("not_found", 404, "no such sequence");
    if (r === "changed") {
      throw new CaptureError("sequence_changed", 409, "The sequence was changed since you loaded it. Reload it, then apply your edit again.", {
        currentRevision: this.d.repo.getSequenceRow(id)?.revision ?? null,
      });
    }
    if (r === "name_taken") throw new CaptureError("name_taken", 409, `${s.appIdentifier} already has a sequence named "${s.name}"`);
    this.log.info("sequence.changed", { action: "updated" });
    this.announce(s.appIdentifier);
    return this.get(id);
  }

  delete(id: string) {
    const row = this.d.repo.getSequenceRow(id);
    if (!row || !this.d.repo.deleteSequence(id)) throw new CaptureError("not_found", 404, "no such sequence");
    this.log.info("sequence.changed", { action: "deleted" });
    this.announce(row.app_identifier);
  }

  test(id: string, q: { session: string; from?: string; to?: string }): SequenceTestResponse {
    const seq = this.get(id);
    const session = this.d.repo.getSessionListRow(q.session);
    if (!session) throw new CaptureError("not_found", 404, "no such session");
    if (session.app_identifier !== seq.sequence.appIdentifier) {
      throw new CaptureError("different_apps", 400, `the sequence is for ${seq.sequence.appIdentifier}; this session is ${session.app_identifier}`);
    }
    const open = this.d.isSessionActive(session.id);
    const events = this.d.repo.listEvents(session.id, { limit: Math.max(this.d.repo.countEvents(session.id), 1), offset: 0, order: "asc" });
    let result;
    try {
      result = evaluateSequence(events, seq.sequence, { from: q.from ?? null, to: q.to ?? null, open });
    } catch (e) {
      if (e instanceof SequenceWindowError) throw new CaptureError(e.code, 400, e.message);
      throw e;
    }
    return {
      sequence: seq,
      session: { id: session.id, appIdentifier: session.app_identifier, startedAt: session.started_at, status: session.status, deviceModel: session.device_model },
      open,
      result,
    };
  }
}
