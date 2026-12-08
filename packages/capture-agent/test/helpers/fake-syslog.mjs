// Stand-in for `idevicesyslog -u <udid> --no-colors -m FirebaseAnalytics -x`
// in tests: prints the lines of a real (redacted) iOS fixture in uneven
// chunks that split lines and multi-line records, then either stays alive
// (a live relay) or exits after N lines with a code (crash / unplug).
// Like the real tool, it first prints `[connected:<udid>]`.
// argv: <fixture> <exitAfterLines|-1> <exitCode> <exitDelayMs> <udid> [disconnectLine 0|1]
// disconnectLine=1: print `[disconnected:<udid>]` before the planned exit (a cable pull).
// FAKE_DISCONNECT_ON_TERM=1: on SIGTERM, print `[disconnected:<udid>]` and exit, as the
// real idevicesyslog does when the agent stops it (seen on the iPhone 16 Pro, 2026-12-08).
import { readFileSync } from "node:fs";

const [file, exitAfter, exitCode, exitDelayMs = "0", udid = "", disconnectLine = "0"] = process.argv.slice(2);
if (process.env.FAKE_DISCONNECT_ON_TERM === "1") {
  process.on("SIGTERM", () => process.stdout.write(`[disconnected:${udid}]\n`, () => process.exit(0)));
}
// FAKE_ECHO_STDIN=1: print the connected line, then echo what the test writes to stdin.
if (process.env.FAKE_ECHO_STDIN === "1") {
  process.stdout.write(`[connected:${udid}]\n`);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => process.stdout.write(chunk));
  setInterval(() => {}, 1 << 30);
} else {

const lines = readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
const limit = Number(exitAfter) >= 0 ? Number(exitAfter) : lines.length;
const text = `[connected:${udid}]\n` + lines.slice(0, limit).map((l) => l + "\n").join("");
let i = 0;
const step = () => {
  if (i >= text.length) {
    const last = disconnectLine === "1" ? `[disconnected:${udid}]\n` : "";
    if (Number(exitAfter) >= 0) setTimeout(() => process.stdout.write(last, () => process.exit(Number(exitCode))), Number(exitDelayMs));
    return;
  }
  const n = 53 + (i % 197);
  process.stdout.write(text.slice(i, i + n), step);
  i += n;
};
step();
if (Number(exitAfter) < 0) setInterval(() => {}, 1 << 30);
}
