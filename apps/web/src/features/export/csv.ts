/**
 * CSV export of an event list (spec §6F). Layout: one row per (event,
 * parameter), in logged order; an event without parameters gets one row with
 * empty parameter columns.
 *
 *  - `raw_value` is the exact logged text, never altered. Cells that start with
 *    = + - @ are NOT escaped (that would change the value): open the file with
 *    a spreadsheet's import dialog rather than by double-clicking it.
 *  - `value_json` is the typed value as JSON, present only when a typed source
 *    supplied one. Nested objects and arrays (e.g. ecommerce `items`) stay in
 *    this one cell as JSON; they are not spread over extra rows or columns.
 *  - `redaction_rules` (last column, Milestone 6): the redaction rules applied
 *    to this file, comma-separated in one cell, on every row; empty when the
 *    file is not redacted. It is last so the earlier columns keep their places.
 *  - RFC 4180: every field quoted, quotes doubled, CRLF between rows; newlines
 *    inside a value are kept. A UTF-8 byte-order mark lets Excel detect UTF-8.
 */
import type { NormalizedEvent } from "@nexus-mobile/event-engine/protocol";

export const CSV_COLUMNS = [
  "session_id",
  "event_id",
  "event_name",
  "device_time_text",
  "device_time_iso",
  "received_at",
  "platform",
  "device_id",
  "app_package",
  "app_version",
  "param_index",
  "param_name",
  "param_short_name",
  "raw_value",
  "type",
  "type_source",
  "value_json",
  "confidence",
  "attribution",
  "record_kind",
  "parser_version",
  "warnings_json",
  "redaction_rules",
] as const;

export const quoteCsv = (v: string) => `"${v.replace(/"/g, '""')}"`;

export function eventsToCsv(events: readonly NormalizedEvent[], opts: { bom?: boolean; redactionRules?: readonly string[] | null } = {}): string {
  const redactionRules = opts.redactionRules?.length ? opts.redactionRules.join(",") : "";
  const lines = [CSV_COLUMNS.map(quoteCsv).join(",")];
  for (const e of events) {
    const base = {
      session_id: e.sessionId,
      event_id: e.id,
      event_name: e.eventName,
      device_time_text: e.timestamps.deviceText,
      device_time_iso: e.timestamps.device ?? "",
      received_at: e.timestamps.received,
      platform: e.platform,
      device_id: e.device.id,
      app_package: e.app.packageName,
      app_version: e.app.versionName ?? "",
      confidence: e.capture.confidence,
      attribution: e.capture.attribution,
      record_kind: e.capture.recordKind,
      parser_version: e.capture.parserVersion,
      warnings_json: e.warnings.length > 0 ? JSON.stringify(e.warnings) : "",
      redaction_rules: redactionRules,
    };
    const params: Array<Record<string, string>> =
      e.parameters.length === 0
        ? [{}]
        : e.parameters.map((p, i) => ({
            param_index: String(i),
            param_name: p.name,
            param_short_name: p.shortName ?? "",
            raw_value: p.rawValue,
            type: p.type,
            type_source: p.typeSource,
            value_json: p.value === undefined ? "" : JSON.stringify(p.value),
          }));
    for (const p of params) {
      const row: Record<string, string> = { ...base, ...p };
      lines.push(CSV_COLUMNS.map((c) => quoteCsv(row[c] ?? "")).join(","));
    }
  }
  return (opts.bom === false ? "" : "﻿") + lines.join("\r\n") + "\r\n";
}
