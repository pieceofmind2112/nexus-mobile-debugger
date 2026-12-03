/**
 * A real agent process for restart tests: the fake adb (and optionally the
 * fake iOS tools) inside a separate node process, so the test can kill -9 it.
 * argv: <dataDir> <port> [fixture]. Prints one JSON line when listening, and
 * one `{ spawned: pid }` line per collector so the test can reap them.
 */
import { startAgent } from "../../src/agent.ts";
import { FakeAdb } from "./fake-adb.ts";
import { FakeIos } from "./fake-ios.ts";

const [dataDir, port, fixture] = process.argv.slice(2);
const adb = new FakeAdb();
if (fixture) adb.fixture = fixture;
const spawnAdb = adb.spawn.bind(adb);
adb.spawn = (args) => {
  const c = spawnAdb(args);
  process.stdout.write(JSON.stringify({ spawned: c.pid }) + "\n");
  return c;
};
const ios = new FakeIos();
const spawnSyslog = ios.spawnSyslog.bind(ios);
ios.spawnSyslog = (args) => {
  const c = spawnSyslog(args);
  process.stdout.write(JSON.stringify({ spawned: c.pid }) + "\n");
  return c;
};
const agent = await startAgent({
  dataDir, port: Number(port), webDist: null, console: "off",
  makeAdb: () => adb, findAdb: () => "/fake/adb", ios,
  timing: { killGraceMs: 500 },
});
process.stdout.write(JSON.stringify({ url: agent.url, token: agent.token, pid: process.pid }) + "\n");
process.on("SIGTERM", () => void agent.shutdown("SIGTERM").then(() => process.exit(0)));
