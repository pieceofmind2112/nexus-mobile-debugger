/**
 * Saved events and saved runs (Milestone 12). Shared by the agent and the browser.
 *
 * - A saved event is a bookmark on a stored event: nothing is copied.
 * - A saved run is a named stored session. Its QA findings are frozen when it
 *   is saved (the session export's `qa` shape), so a later rule change does
 *   not change an old comparison. One run per app can be the baseline.
 *
 * Both live in the agent's database (migration 9). Retention keeps a session
 * that is a run or holds a saved event; deleting it yourself needs
 * `includeSaved`.
 */
import { z } from "zod";
import { QaSummarySchema, SessionQaSchema } from "./export-format.ts";
import { NormalizedEventSchema } from "./schemas.ts";
import { MatchModeSchema, RunComparisonSchema } from "./compare.ts";

/** Session fields a saved event is listed with. */
export const SavedEventSessionSchema = z.object({
  id: z.string(),
  device_id: z.string(),
  platform: z.string(),
  app_identifier: z.string(),
  app_version: z.string().nullable(),
  started_at: z.string(),
  status: z.string(),
  device_model: z.string().nullable(),
});
export type SavedEventSession = z.infer<typeof SavedEventSessionSchema>;

export const SavedEventEntrySchema = z.object({ savedAt: z.string(), event: NormalizedEventSchema, session: SavedEventSessionSchema });
export type SavedEventEntry = z.infer<typeof SavedEventEntrySchema>;

/** `GET /api/saved-events?limit&offset`: newest saved first. */
export const SavedEventListSchema = z.object({
  savedEvents: z.array(SavedEventEntrySchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type SavedEventList = z.infer<typeof SavedEventListSchema>;

/** `GET /api/saved-events/ids`. */
export const SavedEventIdsSchema = z.object({ ids: z.array(z.string()) });
/** `PUT /api/saved-events/:eventId`. */
export const SaveEventResponseSchema = z.object({ eventId: z.string(), savedAt: z.string() });

export const RUN_NAME_MAX = 120;
export const RunNameSchema = z.string().trim().min(1, "the name is empty").max(RUN_NAME_MAX);

/** The frozen QA of a run, without the rule set and findings (those stay in the agent and feed comparisons). */
export const SavedRunQaSchema = z.object({
  engineVersion: z.string(),
  computedAt: z.string(),
  ruleSetRevision: z.number().int().nullable(),
  summary: QaSummarySchema,
});

/** On a session listing: the run this session is, if any. */
export const SessionRunRefSchema = z.object({ id: z.string(), name: z.string(), isBaseline: z.boolean() });
export type SessionRunRef = z.infer<typeof SessionRunRefSchema>;

export const SavedRunSchema = z.object({
  id: z.string(),
  name: z.string(),
  savedAt: z.string(),
  isBaseline: z.boolean(),
  appIdentifier: z.string(),
  sessionId: z.string(),
  qa: SavedRunQaSchema,
});
export type SavedRun = z.infer<typeof SavedRunSchema>;

export const SavedRunResponseSchema = z.object({ run: SavedRunSchema });

export const CreateSavedRunBodySchema = z.object({ sessionId: z.string().min(1).max(128), name: RunNameSchema }).strict();
export const UpdateSavedRunBodySchema = z
  .object({ name: RunNameSchema.optional(), baseline: z.boolean().optional() })
  .strict()
  .refine((b) => b.name !== undefined || b.baseline !== undefined, "send name, baseline or both");

export const CompareQuerySchema = z
  .object({ against: z.string().min(1).max(128), volatile: z.enum(["ignore", "include"]).default("ignore"), match: MatchModeSchema.default("sequence") })
  .strict();

/** `GET /api/saved-runs/:id/compare?against=<runId>&volatile=&match=`. */
export const RunComparisonResponseSchema = z.object({ run: SavedRunSchema, baseline: SavedRunSchema, comparison: RunComparisonSchema });
export type RunComparisonResponse = z.infer<typeof RunComparisonResponseSchema>;

/**
 * `GET /api/saved-runs/:id/findings` (Milestone 18): the run's QA as frozen when
 * it was saved (every result that is not a pass, the summary and the rules).
 */
export const RunFindingsResponseSchema = z.object({ run: SavedRunSchema, qa: SessionQaSchema });
export type RunFindingsResponse = z.infer<typeof RunFindingsResponseSchema>;

/** 409 `session_saved` details: what is saved in each session a delete would remove. */
export const SavedInSessionSchema = z.object({ sessionId: z.string(), runName: z.string().nullable(), savedEvents: z.number().int() });
export type SavedInSession = z.infer<typeof SavedInSessionSchema>;
export const SessionSavedDetailsSchema = z.object({ saved: z.array(SavedInSessionSchema) });

/** A default run name: `<app> · <start time>` (the dialog lets the user change it). */
export function defaultRunName(appIdentifier: string, startedAt: string, format: (iso: string) => string = (s) => s.replace("T", " ").slice(0, 16)): string {
  return `${appIdentifier} · ${format(startedAt)}`.slice(0, RUN_NAME_MAX);
}
