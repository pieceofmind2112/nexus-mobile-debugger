/**
 * Redacts identifiers from a captured Firebase Analytics log before it is
 * committed as a fixture. Replacements are deterministic and keep the
 * original shape (a gmp_app_id stays gmp_app_id-shaped, a UUID stays a UUID),
 * so the parser sees the same structure it would see on a real device.
 *
 * The rules live in packages/event-engine/src/redact.ts; the UI's export
 * dialog uses the same ones.
 *
 * Usage: node scripts/redact-fixture.ts <input.log> <output.log>
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRedactor } from "../packages/event-engine/src/redact.ts";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node scripts/redact-fixture.ts <input> <output>");
  process.exit(2);
}

writeFileSync(output, createRedactor().text(readFileSync(input, "utf8")));
console.log(`redacted ${input} -> ${output}`);
