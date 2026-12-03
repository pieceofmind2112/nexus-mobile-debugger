import type { NormalizedEvent, Parameter } from "../schemas.ts";
import type { IosEvent, IosParam } from "./syslog-parser.ts";
import { inferSyslogTime, type SyslogClock } from "./time.ts";

export interface IosNormalizeContext {
  id: string;
  sessionId: string;
  device: NormalizedEvent["device"];
  app: { packageName: string; versionName?: string; versionCode?: string };
  receivedAt: string;
  parserVersion: string;
  clock: SyslogClock;
  attribution: "launch_pid" | "pid_process_list" | "ambiguous";
  /** What the pid resolved to (absent when ambiguous). */
  resolved?: { bundleId: string; executable?: string };
  /** Extra warnings from attribution. */
  warnings?: string[];
  /** Raw record ids of every line behind the event, in order. */
  rawIds: number[];
}

function toParameter(p: IosParam): Parameter {
  const out: Parameter = { name: p.name, rawValue: p.raw, type: "unknown", typeSource: "log_text" };
  if (p.shortName !== undefined) out.shortName = p.shortName;
  return out;
}

/**
 * Maps a parsed iOS event to the canonical model (spec §5). Parameters are the
 * ones the app logged (I-ACS023051), in printed order (sorted by key, not the
 * app's order), every one typed `unknown`: the log text carries no types.
 */
export function normalizeIosEvent(e: IosEvent, ctx: IosNormalizeContext): NormalizedEvent {
  const t = inferSyslogTime(e.timestamp, ctx.clock);
  const warnings = [...e.warnings, ...(ctx.warnings ?? [])];
  let confidence = e.confidence;
  if (ctx.attribution === "ambiguous" && confidence === "high") confidence = "medium";
  const ev: NormalizedEvent = {
    id: ctx.id,
    sessionId: ctx.sessionId,
    platform: "ios",
    device: ctx.device,
    app: { ...ctx.app },
    timestamps: {
      device: t.iso,
      deviceText: e.timestamp,
      deviceEpochMs: t.epochMs,
      received: ctx.receivedAt,
      ...(t.iso ? { deviceTimeInferred: { year: true, zone: true, source: ctx.clock.source, utcOffsetMinutes: ctx.clock.utcOffsetMinutes } } : {}),
    },
    eventName: e.eventName,
    origin: e.origin,
    parameters: e.params.map(toParameter),
    capture: {
      source: "firebase_analytics_log",
      recordKind: "logging_event_record",
      parserVersion: ctx.parserVersion,
      confidence,
      attribution: ctx.attribution,
      rawRecordIds: ctx.rawIds,
      ios: {
        pid: e.pid,
        processName: e.process,
        ...(e.library !== undefined ? { library: e.library } : {}),
        level: e.level,
        sdkVersion: e.sdkVersion,
        debugMarked: e.debugMode,
        ...(e.loggedParams ? { sdkLoggedParameters: e.loggedParams.map(toParameter) } : {}),
        ...(ctx.resolved ? { resolvedBundleId: ctx.resolved.bundleId } : {}),
        ...(ctx.resolved?.executable ? { executable: ctx.resolved.executable } : {}),
      },
    },
    warnings,
  };
  if (e.shortName !== undefined) ev.eventShortName = e.shortName;
  if (e.loggedParams) {
    // The final record should repeat every logged param, adding only _dbg / _r.
    const logged = new Map(e.loggedParams.map((p) => [p.name, p.raw]));
    for (const p of e.params) {
      if (!logged.has(p.name)) warnings.push(`parameter ${p.name} is missing from the SDK's "Event logged" record`);
      else if (logged.get(p.name) !== p.raw) warnings.push(`parameter ${p.name} differs in the SDK's "Event logged" record`);
    }
  } else {
    warnings.push(`no "Event logged" (I-ACS023072) record was seen for this event`);
  }
  return ev;
}
