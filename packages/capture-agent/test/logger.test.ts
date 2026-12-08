/** Milestone 6: structured application log format, levels, rotation and what it refuses to carry. */
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { describe, expect, test } from "vitest";
import { createConsoleSink, createLogger, formatText, LOG_EVENTS, parseLogLevel } from "../src/runtime/logger.ts";

const scratch = () => mkdtempSync(join(tmpdir(), "nexus-mobile-m6-log-"));
const NOW = () => new Date("2026-12-03T21:09:01.123Z");

describe("application log", () => {
  test("one JSON object per line with ts, level, code, msg and the code's fields; a readable console line", () => {
    const dir = scratch();
    const consoleLines: string[] = [];
    const log = createLogger({ dir, now: NOW, write: (l) => consoleLines.push(l) });
    log.info("capture.state", { sessionId: "ses_1", deviceId: "R5CR206FTHB", platform: "android", state: "running", events: 3, rawLines: 40 });
    const [line] = readFileSync(join(dir, "agent.log"), "utf8").trim().split("\n");
    expect(JSON.parse(line)).toEqual({
      ts: "2026-12-03T21:09:01.123Z", level: "info", code: "capture.state", msg: "capture state changed",
      sessionId: "ses_1", deviceId: "R5CR206FTHB", platform: "android", state: "running", events: 3, rawLines: 40,
    });
    expect(consoleLines[0]).toBe("2026-12-03T21:09:01.123Z INFO  capture.state  capture state changed  sessionId=ses_1 deviceId=R5CR206FTHB platform=android state=running events=3 rawLines=40");
    expect((statSync(join(dir, "agent.log")).mode & 0o777).toString(8)).toBe("600");
    expect((statSync(dir).mode & 0o777).toString(8)).toBe("700");
  });

  test("fields a code does not declare are dropped (a captured value cannot ride along)", () => {
    const lines: string[] = [];
    const log = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
    log.warn("security.request_refused", { status: 401, errorCode: "unauthorized", method: "GET", path: "/api/devices", rawText: "Logging event: …", value: "secret", authorization: "Bearer x" });
    expect(JSON.parse(lines[0])).toEqual({ ts: expect.any(String), level: "warn", code: "security.request_refused", msg: "request refused", status: 401, errorCode: "unauthorized", method: "GET", path: "/api/devices" });
  });

  test("no code declares a field for a token, a raw line or a parameter value", () => {
    const forbidden = /token$|^token|raw|value|line|param|header|body|authorization|stderr/i;
    for (const [code, spec] of Object.entries(LOG_EVENTS)) {
      for (const f of spec.fields) expect(forbidden.test(f) && f !== "tokenPath" && f !== "rawLines" && f !== "deletedRawLines", `${code}.${f}`).toBe(false);
    }
  });

  test("registered secrets are scrubbed from every string field; long strings are capped", () => {
    const lines: string[] = [];
    const log = createLogger({ dir: null, console: "json", write: (l) => lines.push(l) });
    const token = "abcDEF0123456789-_tokentokentoken";
    log.addSecret(token);
    log.error("agent.uncaught_exception", { message: `failed with ${token} in it`, stack: "x".repeat(2000) });
    const e = JSON.parse(lines[0]);
    expect(e.message).toBe("failed with [redacted-token] in it");
    expect(lines[0]).not.toContain(token);
    expect(e.stack.length).toBeLessThan(600);
  });

  test("levels: below the minimum is not written; unknown level names fall back to info", () => {
    const lines: string[] = [];
    const log = createLogger({ dir: null, console: "json", level: "warn", write: (l) => lines.push(l) });
    log.debug("agent.starting", {});
    log.info("agent.starting", {});
    log.warn("agent.lock_stale", { stalePid: 1 });
    expect(lines.map((l) => JSON.parse(l).level)).toEqual(["warn"]);
    expect(parseLogLevel("verbose")).toBe("info");
    expect(parseLogLevel("debug")).toBe("debug");
  });

  test("size-based rotation keeps N old files", () => {
    const dir = scratch();
    const log = createLogger({ dir, maxBytes: 400, keep: 2, console: "off" });
    for (let i = 0; i < 40; i++) log.info("retention.run", { trigger: "timer", enabled: true, deletedSessions: i, deletedEvents: 0, deletedRawLines: 0, skippedActive: 0, bytesFreed: 0 });
    expect(readdirSync(dir).sort()).toEqual(["agent.log", "agent.log.1", "agent.log.2"]);
    for (const f of readdirSync(dir)) {
      expect(statSync(join(dir, f)).size).toBeLessThanOrEqual(400);
      for (const l of readFileSync(join(dir, f), "utf8").trim().split("\n")) expect(() => JSON.parse(l)).not.toThrow();
    }
    // The newest entry is in agent.log.
    expect(readFileSync(join(dir, "agent.log"), "utf8")).toContain('"deletedSessions":39');
    expect(existsSync(join(dir, "agent.log.3"))).toBe(false);
  });

  test("text format quotes values with spaces", () => {
    expect(formatText({ ts: "t", level: "warn", code: "c", msg: "m", path: "/a b" })).toBe('t WARN  c  m  path="/a b"');
  });

  test("a console sink that throws is turned off; the file log keeps going and records console_lost once", () => {
    const dir = scratch();
    let calls = 0;
    const log = createLogger({
      dir, now: NOW,
      write: () => {
        calls++;
        throw Object.assign(new Error("write EIO"), { code: "EIO" });
      },
    });
    log.info("agent.stopping", { signal: "SIGHUP" });
    log.warn("agent.lock_stale", { stalePid: 1 });
    log.info("agent.stopped", { signal: "SIGHUP", captures: 0 });
    expect(calls).toBe(1);
    const codes = readFileSync(join(dir, "agent.log"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { code: string; errorCode?: string });
    expect(codes.map((e) => e.code)).toEqual(["agent.stopping", "agent.console_lost", "agent.lock_stale", "agent.stopped"]);
    expect(codes[1].errorCode).toBe("EIO");
  });

  test("a stream that fails with EIO or EPIPE (terminal gone) is never written again and raises no uncaught error", async () => {
    const written: string[] = [];
    let fail: string | null = null;
    const stream = () =>
      new Writable({
        write(chunk: Buffer, _enc, cb) {
          if (fail) return cb(Object.assign(new Error(`write ${fail}`), { code: fail }));
          written.push(chunk.toString());
          cb();
        },
      });
    const out = stream();
    const err = stream();
    const sink = createConsoleSink(out, err);
    sink.write("one", "info");
    fail = "EIO";
    // Without the sink's 'error' listeners this rejection would be an uncaught exception.
    sink.write("two", "error");
    await new Promise((r) => setImmediate(r));
    expect(sink.lostCode).toBe("EIO");
    fail = null;
    sink.write("three", "info");
    sink.write("four", "warn");
    await new Promise((r) => setImmediate(r));
    expect(written).toEqual(["one\n"]);
    expect(out.listenerCount("error")).toBe(1);

    const pipeErr = stream();
    fail = "EPIPE";
    const sink2 = createConsoleSink(pipeErr, pipeErr);
    sink2.write("x", "warn");
    await new Promise((r) => setImmediate(r));
    expect(sink2.lostCode).toBe("EPIPE");
    expect(pipeErr.listenerCount("error")).toBe(1);
  });
});
