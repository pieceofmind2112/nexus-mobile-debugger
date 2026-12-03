/**
 * The per-launch agent token reaches the page in a <meta> tag of index.html.
 * Dependency-free so the Vite config can import it (`@ga4md/event-engine/token-meta`).
 */
/** Name of the <meta> tag that carries the per-launch token into the page. */
export const TOKEN_META_NAME = "ga4md-agent-token";

/**
 * Fills the `<meta name="ga4md-agent-token" content="">` placeholder of the
 * UI's index.html. Used by the agent (built UI) and the Vite dev plugin.
 */
/** The token in an index.html served by the agent (or the Vite dev plugin), or null if it has none. */
export function extractTokenMeta(html: string): string | null {
  const m = new RegExp(`<meta name="${TOKEN_META_NAME}" content="([A-Za-z0-9_-]*)"`).exec(html);
  return m && m[1] ? m[1] : null;
}

export function injectTokenMeta(html: string, token: string): string {
  const re = new RegExp(`<meta name="${TOKEN_META_NAME}" content="[^"]*"\\s*/?>`);
  if (!re.test(html)) throw new Error(`index.html has no <meta name="${TOKEN_META_NAME}"> placeholder`);
  // Agent tokens are base64url; drop anything else rather than escape it into HTML.
  const safe = token.replace(/[^A-Za-z0-9_-]/g, "");
  return html.replace(re, `<meta name="${TOKEN_META_NAME}" content="${safe}" />`);
}
