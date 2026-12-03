/**
 * Redacts identifiers from a captured Firebase Analytics log before it is
 * committed as a fixture. Replacements are deterministic and keep the
 * original shape (a gmp_app_id stays gmp_app_id-shaped, a UUID stays a UUID),
 * so the parser sees the same structure it would see on a real device.
 *
 * Usage: node scripts/redact-fixture.ts <input.log> <output.log>
 */
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/redact-fixture.ts <input> <output>");
  process.exit(2);
}

function counterMap(make: (n: number) => string) {
  const seen = new Map<string, string>();
  return (original: string) => {
    let v = seen.get(original);
    if (!v) {
      v = make(seen.size + 1);
      seen.set(original, v);
    }
    return v;
  };
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const gmpAppId = counterMap((n) => `1:${pad(n, 12)}:android:${pad(n, 16)}`);
const uuid = counterMap((n) => `00000000-0000-4000-8000-${pad(n, 12)}`);
const sessionId = counterMap((n) => String(1000000000 + n));
const opaque = counterMap((n) => `REDACTED${pad(n, 4)}`);

let text = readFileSync(input, "utf8");

text = text
  // Firebase app ids (Android and iOS forms)
  .replace(/\b1:\d{6,}:(android|ios):[0-9a-f]+\b/g, (m) => gmpAppId(m))
  // UUIDs (advertising id, app-generated session ids, …)
  .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, (m) => uuid(m.toLowerCase()))
  // GA session id, in event params and user-property lines
  .replace(/(ga_session_id\(_sid\)[=,] ?)(\d+)/g, (_m, p, v) => p + sessionId(v))
  // Batch-dump identity fields
  .replace(
    /((?:app_instance_id|firebase_instance_id|resettable_device_id|dev_cert_hash|consent_signals|consent_diagnostics): )(\S+)/g,
    (_m, p, v) => p + opaque(v),
  );

writeFileSync(output, text);
console.log(`redacted ${input} -> ${output}`);
