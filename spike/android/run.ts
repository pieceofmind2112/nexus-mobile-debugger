/**
 * Prints what the spike parser extracts from a captured logcat file.
 * Usage: node spike/android/run.ts <logfile> [packageName] [--json]
 */
import { readFileSync } from "node:fs";
import { parseFirebaseLogcat } from "./parse-firebase-logcat.ts";

const args = process.argv.slice(2);
const json = args.includes("--json");
const [file, pkg] = args.filter((a) => a !== "--json");
if (!file) {
  console.error("usage: node spike/android/run.ts <logfile> [packageName] [--json]");
  process.exit(2);
}

const result = parseFirebaseLogcat(readFileSync(file, "utf8"));
const events = pkg ? result.events.filter((e) => e.appId === pkg) : result.events;

if (json) {
  console.log(JSON.stringify({ ...result, events }, null, 2));
  process.exit(0);
}

console.log(`parser ${result.parserVersion} — ${result.stats.records} records, ${result.stats.unrecognisedLines} unrecognised lines`);
console.log(`app ids learned: ${JSON.stringify(result.appIdsByGmpAppId)}`);
console.log(`events: ${result.events.length} total, ${events.length} shown${pkg ? ` for ${pkg}` : ""}\n`);
for (const e of events) {
  const flag = e.warnings.length ? ` ⚠ ${e.warnings.length}` : "";
  console.log(`${e.timestamp}  ${e.eventName.padEnd(30)} ${String(e.params.length).padStart(2)} params  [${e.source}/${e.confidence}] ${e.appId ?? "?"}${flag}`);
}
if (result.rejected.length) {
  console.log("\nrejected by SDK:");
  for (const r of result.rejected) console.log(`${r.timestamp}  ${r.eventName}  (${r.appId ?? "?"}) — ${r.reason}`);
}
const diag = result.diagnostics.filter((d) => d.code !== "unrecognised_line");
if (diag.length) {
  console.log("\ndiagnostics:");
  for (const d of diag) console.log(`  line ${d.lineNo}: ${d.code} ${d.message}`);
}
