/**
 * Whole-file convenience wrapper around the incremental parser, for fixtures
 * and imported logs. Raw ids are 1-based line numbers.
 */
import { AndroidLogcatParser, ANDROID_PARSER_VERSION, type AndroidParsedEvent, type AndroidRejectedEvent, type ParserDiagnostic } from "./parser.ts";

export interface ParseTextResult {
  parserVersion: string;
  events: AndroidParsedEvent[];
  rejected: AndroidRejectedEvent[];
  appIdsByGmpAppId: Record<string, string>;
  diagnostics: ParserDiagnostic[];
  stats: { lines: number; records: number; unrecognisedLines: number };
}

export function parseFirebaseLogcat(text: string): ParseTextResult {
  const parser = new AndroidLogcatParser();
  const lines = text.split("\n");
  const result: ParseTextResult = {
    parserVersion: ANDROID_PARSER_VERSION,
    events: [],
    rejected: [],
    appIdsByGmpAppId: parser.appIdsByGmpAppId,
    diagnostics: [],
    stats: { lines: lines.length, records: 0, unrecognisedLines: 0 },
  };
  const collect = (outputs: ReturnType<AndroidLogcatParser["flush"]>) => {
    for (const o of outputs) {
      if (o.kind === "event") result.events.push(o.event);
      else if (o.kind === "rejected") result.rejected.push(o.rejected);
      else if (o.kind === "diagnostic") result.diagnostics.push(o.diagnostic);
    }
  };
  lines.forEach((text, i) => {
    const r = parser.push({ id: i + 1, text });
    if (r.record) result.stats.records++;
    if (r.status === "unrecognised") result.stats.unrecognisedLines++;
    collect(r.outputs);
  });
  collect(parser.flush());
  return result;
}
