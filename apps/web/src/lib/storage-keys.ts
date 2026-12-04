/** localStorage keys the UI keeps between visits. */
export const PREFS_KEY = "nexus-mobile.prefs.v1";
export const LAYOUT_KEY = "nexus-mobile.layout.v1";
// legacy-ga4md: the Milestone 7 keys, moved to the new ones on first read. Remove in M9.
export const LEGACY_PREFS_KEY = "ga4md.prefs.v1";
// legacy-ga4md: see LEGACY_PREFS_KEY. Remove in M9.
export const LEGACY_LAYOUT_KEY = "ga4md.layout.v1";

type KeyStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * legacy-ga4md (remove in M9): when `key` is missing and `legacyKey` is set,
 * copy the stored text as it is, then remove the old key. The text is not
 * checked here: a bad value is ignored by its reader, as before.
 */
export function adoptLegacyKey(key: string, legacyKey: string, storage: KeyStore = localStorage): void {
  try {
    if (storage.getItem(key) !== null) return;
    const old = storage.getItem(legacyKey);
    if (old === null) return;
    storage.setItem(key, old);
    storage.removeItem(legacyKey);
  } catch {
    // Storage unavailable: preferences are a convenience only.
  }
}
