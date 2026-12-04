/**
 * Every test worker, and every child process that inherits its environment,
 * gets a scratch HOME. A test that forgets an explicit data-dir variable then
 * finds an empty scratch home, never the real ~/.nexus-mobile or the old
 * ~/.ga4-mobile-debugger (which an agent start would adopt).
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.HOME = mkdtempSync(join(tmpdir(), "nexus-mobile-test-home-"));
