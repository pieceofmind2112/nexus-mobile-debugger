/**
 * Platform-neutral half of ingest: raw line -> SQLite first, diagnostics,
 * counts, and notifications that go out only after the transaction commits
 * (so a browser is never told about a row that was rolled back). The Android
 * (ingest.ts) and iOS (adapters/ios/ios-ingest.ts) interpreters extend it.
 */
import type { AgentNotification, IngestCounts } from "@nexus-mobile/event-engine";
import type { Repository } from "../db/repository.ts";

export type Severity = "info" | "warning" | "error";

export abstract class IngestCore {
  readonly counts: IngestCounts = {
    rawLines: 0, events: 0, rejected: 0, diagnostics: 0, otherAppEvents: 0, typedUpgrades: 0, lastEventName: null, lastEventAt: null,
  };
  protected seq = 0;
  protected readonly repo: Repository;
  protected readonly sessionId: string;
  /** raw_records.source for every line this ingest stores ("logcat", "idevicesyslog"). */
  protected readonly source: string;
  private readonly notify: (n: AgentNotification) => void;
  private txDepth = 0;
  private queued: AgentNotification[] = [];

  constructor(repo: Repository, sessionId: string, source: string, notify?: (n: AgentNotification) => void) {
    this.repo = repo;
    this.sessionId = sessionId;
    this.source = source;
    this.notify = notify ?? (() => {});
  }

  /** Runs `fn` in a transaction; queued notifications go out after COMMIT and are dropped on ROLLBACK. */
  protected tx(fn: () => void) {
    this.txDepth++;
    try {
      this.repo.transaction(fn);
    } catch (e) {
      if (this.txDepth === 1) this.queued = [];
      throw e;
    } finally {
      this.txDepth--;
    }
    if (this.txDepth === 0) {
      const out = this.queued;
      this.queued = [];
      for (const n of out) {
        try {
          this.notify(n);
        } catch {
          // A broken listener must never break ingest.
        }
      }
    }
  }

  protected send(n: AgentNotification) {
    if (this.txDepth > 0) this.queued.push(n);
    else {
      try {
        this.notify(n);
      } catch {
        // see tx()
      }
    }
  }

  /** Persists one raw line before anything parses it. */
  protected insertRaw(text: string, receivedAt: string, status: string): number {
    const id = this.repo.insertRaw(this.sessionId, ++this.seq, receivedAt, this.source, text, status);
    this.counts.rawLines++;
    return id;
  }

  /** An unterminated line left when the collector exited. Kept as evidence, not parsed. */
  handlePartial(text: string, receivedAt = new Date().toISOString()) {
    const id = this.insertRaw(text, receivedAt, "partial_line");
    this.agentDiagnostic("partial_line", "warning", "collector exited in the middle of a line; it is kept raw and not parsed", [id], receivedAt);
  }

  /** Lifecycle notes (start, disconnect, restart, stop) shown alongside parser diagnostics. */
  agentDiagnostic(code: string, severity: Severity, message: string, rawIds: number[] = [], at = new Date().toISOString()) {
    this.diagnostic("agent", code, severity, message, rawIds, at);
  }

  protected parserDiagnostic(code: string, severity: Severity, message: string, rawIds: number[], at: string) {
    this.diagnostic("parser", code, severity, message, rawIds, at);
  }

  private diagnostic(source: "parser" | "agent", code: string, severity: Severity, message: string, rawIds: number[], at: string) {
    const id = this.repo.insertDiagnostic({ sessionId: this.sessionId, source, code, severity, message, rawIds, at });
    this.counts.diagnostics++;
    if (severity !== "info") {
      this.send({ type: "parser.warning", payload: { id, sessionId: this.sessionId, source, code, severity, message, rawRecordIds: rawIds, at } });
    }
  }
}
