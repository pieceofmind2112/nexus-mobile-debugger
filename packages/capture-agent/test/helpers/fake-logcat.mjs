// Stand-in for `adb logcat -T <epoch>` in tests: prints the lines of a real
// fixture whose device time is >= the -T value (like logcat does), optionally
// in small chunks that split lines, then either stays alive (like a live
// logcat) or exits after N lines with a given code (simulating a crash).
// argv: <fixture> <fromEpochMs> <exitAfterLines|-1> <exitCode>
import { readFileSync } from "node:fs";

const [file, fromMs, exitAfter, exitCode] = process.argv.slice(2);
const lines = readFileSync(file, "utf8").split("\n").filter((l) => l !== "");
const epoch = (l) => {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}\.\d{3}) ([+-]\d{2})(\d{2})/.exec(l);
  return m ? Date.parse(`${m[1]}T${m[2]}${m[3]}:${m[4]}`) : null;
};
const out = ["--------- beginning of main", ...lines.filter((l) => (epoch(l) ?? -Infinity) >= Number(fromMs))];
const limit = Number(exitAfter) >= 0 ? Number(exitAfter) : out.length;
const text = out.slice(0, limit).map((l) => l + "\n").join("");
// Write in uneven chunks so lines are split across 'data' events.
let i = 0;
const step = () => {
  if (i >= text.length) {
    if (Number(exitAfter) >= 0) {
      // A crash mid-line: emit half of the next line without a newline.
      const next = out[limit];
      if (next) process.stdout.write(next.slice(0, 20));
      process.stdout.write("", () => process.exit(Number(exitCode)));
    }
    return;
  }
  const n = 37 + (i % 211);
  process.stdout.write(text.slice(i, i + n), step);
  i += n;
};
step();
if (Number(exitAfter) < 0) setInterval(() => {}, 1 << 30);
