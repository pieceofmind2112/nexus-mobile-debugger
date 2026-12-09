import type { Platform } from "@nexus-mobile/event-engine/protocol";
import { packageNameError } from "../../app/actions.ts";

/**
 * What the Bundle ID / App package dropdown offers: the recent apps that are
 * valid for the selected device's platform (an iPhone is not offered an
 * Android package with `_` in it, an Android phone not a bundle ID with `-`).
 *
 * `query` null: the list was opened from the toggle or the arrow keys, so every
 * recent app is shown, whatever the field holds. A string: the user is typing,
 * so only apps containing it are shown (case ignored). A native <datalist>
 * always filtered by the field's value, and the field is pre-filled with the
 * last app, so it only ever offered that one app.
 */
export function appSuggestions(recent: readonly string[], platform: Platform, query: string | null): string[] {
  const valid = [...new Set(recent.map((p) => p.trim()))].filter((p) => p !== "" && packageNameError(p, platform) === null);
  const q = query?.trim().toLowerCase() ?? "";
  return q === "" ? valid : valid.filter((p) => p.toLowerCase().includes(q));
}
