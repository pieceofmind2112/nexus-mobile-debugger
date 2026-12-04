import { extractTokenMeta, TOKEN_META_NAME } from "@nexus-mobile/event-engine/token-meta";

/**
 * The per-launch agent token, placed in index.html by the agent or the Vite
 * dev plugin. Kept in memory only: never in a URL, localStorage or a cookie.
 */
export function readAgentToken(doc: Document = document): string {
  return doc.querySelector<HTMLMetaElement>(`meta[name="${TOKEN_META_NAME}"]`)?.content.trim() ?? "";
}

/**
 * After the agent restarts it has a new token, and it puts it only in its
 * index page. This re-reads that page (same origin, not cached) and returns
 * the token in it, or null. Other origins cannot do this: the agent sends no
 * CORS headers and checks Host.
 */
export async function fetchAgentToken(fetchImpl: typeof fetch = (...a) => fetch(...a), path = "/"): Promise<string | null> {
  try {
    const res = await fetchImpl(path, { cache: "no-store", credentials: "same-origin", headers: { accept: "text/html" } });
    if (!res.ok) return null;
    return extractTokenMeta(await res.text());
  } catch {
    return null;
  }
}
