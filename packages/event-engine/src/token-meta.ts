/**
 * The per-launch agent token reaches the page in a <meta> tag of index.html.
 * Dependency-free so the Vite config can import it (`@nexus-mobile/event-engine/token-meta`).
 */
/** Name of the <meta> tag that carries the per-launch token into the page. */
export const TOKEN_META_NAME = "nexus-mobile-agent-token";
// legacy-ga4md: the Milestone 7 tag name, in a page (or a UI build) from before the upgrade. Read and filled, never written into a new page. Remove in M9.
export const LEGACY_TOKEN_META_NAME = "ga4md-agent-token";

/** The token in an index.html served by the agent (or the Vite dev plugin), or null if it has none. */
export function extractTokenMeta(html: string): string | null {
  for (const name of [TOKEN_META_NAME, LEGACY_TOKEN_META_NAME]) {
    const m = new RegExp(`<meta name="${name}" content="([A-Za-z0-9_-]*)"`).exec(html);
    if (m && m[1]) return m[1];
  }
  return null;
}

/**
 * Fills the `<meta name="nexus-mobile-agent-token" content="">` placeholder of
 * the UI's index.html. Used by the agent (built UI) and the Vite dev plugin. A
 * UI built before Milestone 8 has the old placeholder; it is filled the same way.
 */
export function injectTokenMeta(html: string, token: string): string {
  // Agent tokens are base64url; drop anything else rather than escape it into HTML.
  const safe = token.replace(/[^A-Za-z0-9_-]/g, "");
  for (const name of [TOKEN_META_NAME, LEGACY_TOKEN_META_NAME]) {
    const re = new RegExp(`<meta name="${name}" content="[^"]*"\\s*/?>`);
    if (re.test(html)) return html.replace(re, `<meta name="${name}" content="${safe}" />`);
  }
  throw new Error(`index.html has no <meta name="${TOKEN_META_NAME}"> placeholder`);
}
