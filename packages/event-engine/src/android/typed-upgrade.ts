/**
 * Upgrading parameter types from an upload `batch {}` dump.
 *
 * The real-time `Logging event:` line carries no types. The upload dump for the
 * same event (often an hour later without debug mode) does. We only upgrade
 * when the match is unambiguous and the batch value's text equals the logged
 * text exactly; the logged raw text is always kept.
 */
import type { Parameter } from "../schemas.ts";
import type { ParsedParam } from "./bundle.ts";

export interface UpgradeCandidate {
  id: string;
  appId: string;
  eventName: string;
  deviceEpochMs: number | null;
  alreadyTyped: boolean;
}

/**
 * How far apart the batch `timestamp_millis` and the logcat line time may be.
 * Never measured on a real matching pair yet (the only captured dump belonged
 * to another app), so this is a conservative assumption, not a finding.
 */
export const UPGRADE_TOLERANCE_MS = 2_000;

export type MatchResult =
  | { matched: true; candidateId: string; deltaMs: number }
  | { matched: false; reason: "no_timestamp" | "no_candidate" | "ambiguous"; candidateIds: string[] };

export function matchUploadEvent(
  batch: { appId?: string; eventName: string; timestampMillis?: number },
  candidates: UpgradeCandidate[],
  toleranceMs = UPGRADE_TOLERANCE_MS,
): MatchResult {
  if (batch.timestampMillis === undefined || !batch.appId) return { matched: false, reason: "no_timestamp", candidateIds: [] };
  const ts = batch.timestampMillis;
  const near = candidates
    .filter((c) => !c.alreadyTyped && c.appId === batch.appId && c.eventName === batch.eventName && c.deviceEpochMs !== null)
    .map((c) => ({ c, d: Math.abs((c.deviceEpochMs as number) - ts) }))
    .filter((x) => x.d <= toleranceMs)
    .sort((a, b) => a.d - b.d);
  if (near.length === 0) return { matched: false, reason: "no_candidate", candidateIds: [] };
  if (near.length > 1 && near[1].d === near[0].d) {
    return { matched: false, reason: "ambiguous", candidateIds: near.map((x) => x.c.id) };
  }
  return { matched: true, candidateId: near[0].c.id, deltaMs: near[0].d };
}

/** Applies batch types to logged parameters. Raw text is never replaced. */
export function applyUploadTypes(logged: Parameter[], batchParams: ParsedParam[]): { parameters: Parameter[]; warnings: string[] } {
  const warnings: string[] = [];
  const byName = new Map<string, ParsedParam[]>();
  for (const b of batchParams) byName.set(b.name, [...(byName.get(b.name) ?? []), b]);
  const parameters = logged.map((p) => {
    const matches = byName.get(p.name) ?? [];
    if (matches.length !== 1) {
      if (matches.length > 1) warnings.push(`upload dump has ${matches.length} values for "${p.name}"; type left unknown`);
      return p;
    }
    const b = matches[0];
    if (b.type === "unknown") return p;
    if (b.raw !== p.rawValue) {
      warnings.push(`upload dump value for "${p.name}" (${JSON.stringify(b.raw)}) differs from logged text (${JSON.stringify(p.rawValue)}); type left unknown`);
      return p;
    }
    return { ...p, type: b.type, value: b.value, typeSource: "upload_batch" as const };
  });
  const loggedNames = new Set(logged.map((p) => p.name));
  for (const b of batchParams) {
    if (!loggedNames.has(b.name)) warnings.push(`upload dump has parameter "${b.name}" that the real-time line did not show`);
  }
  return { parameters, warnings };
}
