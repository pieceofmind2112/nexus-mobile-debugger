import { TOKEN_META_NAME } from "@ga4md/event-engine/token-meta";

/**
 * The per-launch agent token, placed in index.html by the agent or the Vite
 * dev plugin. Kept in memory only: never in a URL, localStorage or a cookie.
 */
export function readAgentToken(doc: Document = document): string {
  return doc.querySelector<HTMLMetaElement>(`meta[name="${TOKEN_META_NAME}"]`)?.content.trim() ?? "";
}
