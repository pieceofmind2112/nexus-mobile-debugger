/**
 * Content-Security-Policy of the served index page (Milestone 10).
 *
 * The page carries exactly one inline script: it applies the saved dark or Windows 98 theme
 * before the first paint (apps/web/index.html). The CSP allows that script and
 * nothing else inline, by the SHA-256 of its text: no 'unsafe-inline', no
 * nonce. The hash is computed from the index.html being served, so a rebuilt
 * UI keeps working without restarting the agent.
 *
 * If the page holds no inline script, or more than one, none is allowed: the
 * page is served with plain `script-src 'self'` (and the agent logs a warning
 * once). The app still works then; only a saved dark or Windows 98 theme may flash.
 */
import { createHash } from "node:crypto";

/** Opening tag, body, closing tag. Attributes cannot contain ">" in our page. */
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/** Text of every inline (no `src`) script in the page, in order, exactly as the browser hashes it. */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(SCRIPT)) if (!/\bsrc\s*=/i.test(m[1])) out.push(m[2]);
  return out;
}

/** CSP source expression for a script text: `'sha256-<base64>'` of its UTF-8 bytes. */
export function scriptHash(text: string): string {
  return `'sha256-${createHash("sha256").update(text, "utf8").digest("base64")}'`;
}

export interface IndexCsp {
  csp: string;
  /** The hash allowed, or null when the page did not hold exactly one inline script. */
  hash: string | null;
  inlineScripts: number;
}

/** The index page's CSP for the page `html` as served, on the agent's `port`. */
export function indexCsp(html: string, port: number): IndexCsp {
  const scripts = inlineScripts(html);
  const hash = scripts.length === 1 ? scriptHash(scripts[0]) : null;
  const csp = [
    "default-src 'self'",
    hash ? `script-src 'self' ${hash}` : "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
  return { csp, hash, inlineScripts: scripts.length };
}
