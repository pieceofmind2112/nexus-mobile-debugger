/**
 * Incremental parser for Firebase Analytics logcat output (FA / FA-SVC tags).
 *
 * Fed one complete line at a time (see LineSplitter for chunked input). Built
 * only against real captures in fixtures/android; anything it cannot identify
 * with confidence becomes a diagnostic or an `unknown` value, never a guess.
 *
 * Record kinds (docs/technical-spike.md §2.2):
 *  - `Logging event: origin=…,name=…,params=Bundle[{…}]` (FA-SVC, real time, untyped)
 *  - `batch { … } // End-of-batch` multi-line dump (FA-SVC, at upload time, typed)
 *  - `Invalid public event name …` (FA, app side, the SDK rejected the event)
 *  - context lines used to attribute service-side events to an app (§2.4)
 */
import { parseBatchBlock, protoField, protoFieldId, typedParam } from "./batch.ts";
import { parseBundleBody, splitLoggedName, type ParsedParam } from "./bundle.ts";
import { androidUserFromUid, deviceTime, isLogcatMarker, parseLogcatLine, type LogcatRecord } from "./logcat-line.ts";

export const ANDROID_PARSER_VERSION = "1.0.0";

/** A batch dump longer than this is treated as truncated (never observed: ~75 lines per bundle). */
const MAX_BATCH_LINES = 20_000;

export interface AndroidParsedEvent {
  source: "logging_event_line" | "upload_batch";
  eventName: string;
  shortName?: string;
  origin?: string;
  params: ParsedParam[];
  appId?: string;
  gmpAppId?: string;
  /** Android user (profile) of the process that logged it. 0 = personal profile. */
  androidUser?: number;
  attribution: "batch_app_id" | "service_context" | "unknown";
  confidence: "high" | "medium" | "low";
  /** Device time as printed by logcat. */
  timestamp: string;
  zone?: string;
  deviceIso: string | null;
  deviceEpochMs: number | null;
  /** Epoch ms from the batch dump (device clock), when available. */
  timestampMillis?: number;
  /** Every raw record this event was read from, context lines included. */
  rawIds: number[];
  warnings: string[];
}

export interface AndroidRejectedEvent {
  eventName: string;
  reason: string;
  appId?: string;
  androidUser?: number;
  pid: number;
  timestamp: string;
  zone?: string;
  deviceIso: string | null;
  deviceEpochMs: number | null;
  rawIds: number[];
}

export interface ParserDiagnostic {
  code: string;
  severity: "info" | "warning" | "error";
  message: string;
  rawIds: number[];
}

export type ParserOutput =
  | { kind: "event"; event: AndroidParsedEvent }
  | { kind: "rejected"; rejected: AndroidRejectedEvent }
  | { kind: "diagnostic"; diagnostic: ParserDiagnostic }
  | { kind: "app_registered"; appId: string; gmpAppId: string; pid: number; androidUser?: number; rawId: number };

/** What a line was, as far as this line alone tells. */
export type LineStatus =
  | "marker"
  | "context"
  | "app_registration"
  | "event"
  | "rejection"
  | "batch"
  | "other"
  | "unrecognised"
  | "diagnostic";

export interface PushResult {
  status: LineStatus;
  record: LogcatRecord | null;
  outputs: ParserOutput[];
}

interface ServiceContext {
  gmpAppId?: string;
  appId?: string;
  rawIds: number[];
  /** Per-thread record counter when the `Parsed config` line was seen. */
  at: number;
}

const LOGGING_EVENT = /^Logging event: origin=([^,]*),name=([^,]*),params=Bundle\[\{(.*)\}\]$/;
const APP_ENABLED = /^App measurement enabled for app package, google app id: (\S+), (\S+)$/;
const EES_POPULATE = /^Populate EES config from database on cache miss\. appId: (\S+)$/;
const PARSED_CONFIG = /^Parsed config\. version, gmp_app_id: \S+, (\S+)$/;
const EES_NOT_LOADED = /^EES not loaded for: (\S+)$/;
const INVALID_NAME = /^Invalid public event name\. Event will not be logged \(FE\): (.*)$/;

export class AndroidLogcatParser {
  /** gmp_app_id -> package, learned from the app-side "App measurement enabled" line. */
  readonly appIdsByGmpAppId: Record<string, string> = {};
  private readonly appIdByPid = new Map<number, string>();
  private readonly serviceCtx = new Map<string, ServiceContext>();
  private readonly pendingAppId = new Map<string, { appId: string; rawId: number }>();
  private readonly threadCounter = new Map<string, number>();
  private readonly batches = new Map<string, Array<LogcatRecord>>();
  private readonly recentByPid = new Map<number, LogcatRecord[]>();

  push(line: { id: number; text: string }): PushResult {
    const text = line.text.replace(/\r$/, "");
    if (text === "" || isLogcatMarker(text)) return { status: "marker", record: null, outputs: [] };
    const r = parseLogcatLine(text, line.id);
    if (!r) {
      return {
        status: "unrecognised",
        record: null,
        outputs: [diag("unrecognised_line", "warning", text.slice(0, 200), [line.id])],
      };
    }
    const outputs: ParserOutput[] = [];
    const status = this.handle(r, outputs);
    this.remember(r);
    return { status, record: r, outputs };
  }

  /** End of input: anything still open is reported, not dropped. */
  flush(): ParserOutput[] {
    const outputs: ParserOutput[] = [];
    for (const [key, lines] of this.batches) {
      outputs.push(diag("truncated_batch", "warning", `batch dump from ${key} never closed`, lines.map((l) => l.id)));
    }
    this.batches.clear();
    return outputs;
  }

  /**
   * Call on a known discontinuity in the stream (lines may be missing). Drops
   * per-thread context so no event is attributed across the gap. The
   * gmp_app_id -> package map is kept: it does not change while apps run.
   */
  reset(): ParserOutput[] {
    const outputs = this.flush();
    this.serviceCtx.clear();
    this.pendingAppId.clear();
    this.recentByPid.clear();
    return outputs;
  }

  /**
   * The capture was paused (Milestone 7): the collector stops, and the next
   * line will come from after the resume. A record still open at this point
   * (an upload batch dump) is cut in half. It is dropped with a warning and
   * never completed with lines from after the resume; its lines stay stored
   * raw. Per-thread context is dropped as in reset().
   */
  cutForPause(): ParserOutput[] {
    const outputs: ParserOutput[] = [];
    for (const [key, lines] of this.batches) {
      outputs.push(
        diag("event_cut_by_pause", "warning",
          `an upload batch dump from ${key} was still open when the capture was paused; it was dropped (never joined with lines logged after the resume). Its lines are kept raw.`,
          lines.map((l) => l.id)),
      );
    }
    this.batches.clear();
    this.serviceCtx.clear();
    this.pendingAppId.clear();
    this.recentByPid.clear();
    return outputs;
  }

  private remember(r: LogcatRecord) {
    const list = this.recentByPid.get(r.pid) ?? [];
    list.push(r);
    if (list.length > 3) list.shift();
    this.recentByPid.set(r.pid, list);
  }

  private handle(r: LogcatRecord, out: ParserOutput[]): LineStatus {
    const msg = r.message;
    const key = `${r.pid}:${r.tid ?? "?"}`;
    const n = (this.threadCounter.get(key) ?? 0) + 1;
    this.threadCounter.set(key, n);

    // --- batch dump accumulation (multi-line, per thread) ------------------
    if (msg === "batch {") {
      const open = this.batches.get(key);
      if (open) out.push(diag("truncated_batch", "warning", `batch dump from ${key} restarted before it closed`, open.map((l) => l.id)));
      this.batches.set(key, [r]);
      return "batch";
    }
    const pending = this.batches.get(key);
    if (pending) {
      pending.push(r);
      if (msg === "} // End-of-batch") {
        this.batches.delete(key);
        this.emitBatch(pending, out);
      } else if (pending.length > MAX_BATCH_LINES) {
        this.batches.delete(key);
        out.push(diag("truncated_batch", "warning", `batch dump from ${key} exceeded ${MAX_BATCH_LINES} lines`, pending.map((l) => l.id)));
      }
      return "batch";
    }

    // --- app side: gmp_app_id -> package ------------------------------------
    let m = APP_ENABLED.exec(msg);
    if (m) {
      const known = this.appIdsByGmpAppId[m[2]];
      if (known && known !== m[1]) {
        out.push(diag("gmp_app_id_conflict", "warning", `${m[2]} was ${known}, now ${m[1]}`, [r.id]));
      }
      this.appIdsByGmpAppId[m[2]] = m[1];
      this.appIdByPid.set(r.pid, m[1]);
      out.push({ kind: "app_registered", appId: m[1], gmpAppId: m[2], pid: r.pid, androidUser: androidUserFromUid(r.uid), rawId: r.id });
      return "app_registration";
    }

    // --- service context lines (§2.4) --------------------------------------
    //   [Populate EES config … appId: X]   (optional, precedes)
    //   Parsed config. version, gmp_app_id: V, G
    //   [EES not loaded for: X]            (optional, follows)
    //   Logging event: …
    m = EES_POPULATE.exec(msg);
    if (m) {
      this.pendingAppId.set(key, { appId: m[1], rawId: r.id });
      return "context";
    }
    m = PARSED_CONFIG.exec(msg);
    if (m) {
      const mapped = this.appIdsByGmpAppId[m[1]];
      const pre = this.pendingAppId.get(key);
      this.pendingAppId.delete(key);
      if (mapped && pre && mapped !== pre.appId) {
        out.push(diag("attribution_conflict", "warning", `${mapped} vs ${pre.appId}`, [pre.rawId, r.id]));
      }
      this.serviceCtx.set(key, {
        gmpAppId: m[1],
        appId: mapped ?? pre?.appId,
        rawIds: pre ? [pre.rawId, r.id] : [r.id],
        at: n,
      });
      return "context";
    }
    m = EES_NOT_LOADED.exec(msg);
    if (m) {
      const c = this.serviceCtx.get(key);
      if (c && !c.appId) c.appId = m[1];
      else if (c && c.appId !== m[1]) out.push(diag("attribution_conflict", "warning", `${c.appId} vs ${m[1]}`, [...c.rawIds, r.id]));
      if (c) c.rawIds.push(r.id);
      return "context";
    }

    // --- real-time event line ---------------------------------------------
    m = LOGGING_EVENT.exec(msg);
    if (m) {
      const { name, shortName } = splitLoggedName(m[2]);
      const { params, warnings } = parseBundleBody(m[3]);
      // Context is kept (not consumed), as in the spike: a stale context only
      // lowers confidence via `distance`, it never silently switches app.
      const c = this.serviceCtx.get(key);
      const distance = c ? n - c.at : Infinity;
      const attributed = c?.appId;
      const confidence: AndroidParsedEvent["confidence"] =
        warnings.length > 0 || !attributed ? (attributed ? "medium" : "low") : distance <= 3 ? "high" : "medium";
      if (!attributed) warnings.push("could not attribute event to an app package");
      const t = deviceTime(r.timestamp, r.zone);
      out.push({
        kind: "event",
        event: {
          source: "logging_event_line",
          eventName: name,
          shortName,
          origin: m[1],
          params,
          appId: attributed,
          gmpAppId: c?.gmpAppId,
          androidUser: androidUserFromUid(r.uid),
          attribution: attributed ? "service_context" : "unknown",
          confidence,
          timestamp: r.timestamp,
          zone: r.zone,
          deviceIso: t.iso,
          deviceEpochMs: t.epochMs,
          rawIds: c ? [...c.rawIds, r.id] : [r.id],
          warnings,
        },
      });
      return "event";
    }
    if (msg.startsWith("Logging event")) {
      out.push(diag("unparsed_logging_event", "warning", msg.slice(0, 200), [r.id]));
      return "diagnostic";
    }

    // --- app-side rejection ------------------------------------------------
    m = INVALID_NAME.exec(msg);
    if (m) {
      const prev = (this.recentByPid.get(r.pid) ?? []).findLast((x) => x.level === "E" && x.message.startsWith("Name must"));
      const t = deviceTime(r.timestamp, r.zone);
      out.push({
        kind: "rejected",
        rejected: {
          eventName: m[1],
          reason: prev?.message ?? "Invalid public event name",
          appId: this.appIdByPid.get(r.pid),
          androidUser: androidUserFromUid(r.uid),
          pid: r.pid,
          timestamp: r.timestamp,
          zone: r.zone,
          deviceIso: t.iso,
          deviceEpochMs: t.epochMs,
          rawIds: prev ? [prev.id, r.id] : [r.id],
        },
      });
      return "rejection";
    }
    return "other";
  }

  private emitBatch(lines: LogcatRecord[], out: ParserOutput[]) {
    const tree = parseBatchBlock(lines.map((l) => ({ id: l.id, message: l.message })));
    const t = deviceTime(lines[0].timestamp, lines[0].zone);
    const bundles = tree.children.filter((c) => c.name === "bundle");
    if (bundles.length === 0) out.push(diag("empty_batch", "info", "batch dump contained no bundle", tree.ids));
    for (const bundle of bundles) {
      const appId = protoField(bundle, "app_id");
      const gmpAppId = protoField(bundle, "gmp_app_id");
      const headerIds = [protoFieldId(bundle, "gmp_app_id"), protoFieldId(bundle, "app_id")].filter((x): x is number => x !== undefined);
      for (const ev of bundle.children.filter((c) => c.name === "event")) {
        const { name, shortName } = splitLoggedName(protoField(ev, "name") ?? "");
        const ts = Number(protoField(ev, "timestamp_millis"));
        const warnings: string[] = [];
        const params = ev.children.filter((c) => c.name === "param").map(typedParam);
        if (params.some((p) => p.type === "unknown")) warnings.push("one or more params had no recognised value field (nested values are kept raw)");
        out.push({
          kind: "event",
          event: {
            source: "upload_batch",
            eventName: name,
            shortName,
            params,
            appId,
            gmpAppId,
            androidUser: androidUserFromUid(lines[0].uid),
            attribution: appId ? "batch_app_id" : "unknown",
            confidence: appId && warnings.length === 0 ? "high" : "medium",
            timestamp: lines[0].timestamp,
            zone: lines[0].zone,
            deviceIso: t.iso,
            deviceEpochMs: t.epochMs,
            timestampMillis: Number.isFinite(ts) ? ts : undefined,
            rawIds: [tree.id, ...headerIds, ...ev.ids],
            warnings,
          },
        });
      }
    }
  }
}

function diag(code: string, severity: ParserDiagnostic["severity"], message: string, rawIds: number[]): ParserOutput {
  return { kind: "diagnostic", diagnostic: { code, severity, message, rawIds } };
}
