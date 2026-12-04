/**
 * QA rules on the agent side (Milestone 4): the stored rule set of an app, and
 * findings computed on read with the shared engine (the browser runs the same
 * functions). Findings are never stored, so a rule change applies at once to
 * every session, including imported ones.
 */
import {
  checkRuleSet,
  defaultRuleSet,
  evaluateEvents,
  QA_ENGINE_VERSION,
  summarize,
  type FindingsResponse,
  type QaSnapshot,
  type StoredRuleSet,
} from "@nexus-mobile/event-engine";
import type { Repository } from "../db/repository.ts";

export class RulesError extends Error {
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

/** The app's saved rules, or the defaults when it has none. */
export function storedRuleSet(repo: Repository, appIdentifier: string): StoredRuleSet {
  const row = repo.getRuleSetRow(appIdentifier);
  if (!row) return { ruleSet: defaultRuleSet(appIdentifier), stored: false, revision: null, updatedAt: null };
  // Validated again on read: a row edited by hand must not reach the engine.
  const c = checkRuleSet(JSON.parse(row.json) as unknown);
  if (!c.ok) throw new RulesError(500, "stored_rules_invalid", `The stored rules for ${appIdentifier} are not valid: ${c.issues[0]}`, { issues: c.issues });
  return { ruleSet: c.value, stored: true, revision: row.revision, updatedAt: row.updated_at };
}

export function saveRuleSet(repo: Repository, appIdentifier: string, body: { ruleSet: unknown; baseRevision: number | null }, now: string): StoredRuleSet {
  const c = checkRuleSet(body.ruleSet);
  if (!c.ok) throw new RulesError(400, c.code, `The rules are not valid: ${c.issues[0]}`, { issues: c.issues });
  if (c.value.appIdentifier !== appIdentifier) {
    throw new RulesError(400, "app_mismatch", `The rules are for ${c.value.appIdentifier}, not ${appIdentifier}.`);
  }
  const revision = repo.putRuleSet(appIdentifier, JSON.stringify(c.value), body.baseRevision, now);
  if (revision === null) {
    const current = repo.getRuleSetRow(appIdentifier);
    throw new RulesError(409, "rules_changed", "The rules were changed since you loaded them. Reload them, then apply your edit again.", {
      currentRevision: current?.revision ?? null,
    });
  }
  return { ruleSet: c.value, stored: true, revision, updatedAt: now };
}

export function snapshotOf(s: StoredRuleSet, now: string): QaSnapshot {
  return { engineVersion: QA_ENGINE_VERSION, computedAt: now, ruleSet: s.ruleSet, ruleSetRevision: s.revision };
}

/** Every result for a session, computed now with the app's current rules. Null if there is no such session. */
export function sessionFindings(repo: Repository, sessionId: string): FindingsResponse | null {
  const session = repo.getSession(sessionId);
  if (!session) return null;
  const rules = storedRuleSet(repo, session.app_identifier);
  const total = repo.countEvents(sessionId);
  const events = repo.listEvents(sessionId, { limit: Math.max(total, 1), offset: 0, order: "asc" });
  const results = evaluateEvents(events, rules.ruleSet);
  return {
    sessionId,
    appIdentifier: session.app_identifier,
    engineVersion: QA_ENGINE_VERSION,
    ruleSetStored: rules.stored,
    ruleSetRevision: rules.revision,
    eventCount: events.length,
    summary: summarize(results, events.length),
    results,
  };
}
