/**
 * One collector child process (`adb logcat`, `idevicesyslog`): stdout split
 * into complete lines, stderr kept, exit reported once with any unterminated
 * tail, and SIGTERM -> SIGKILL on stop. Restart and reconnect policy is the
 * adapter's: it creates a new ChildCollector for every spawn.
 */
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { LineSplitter } from "@nexus-mobile/event-engine";

export interface CollectorHandlers {
  /** Complete lines from one stdout chunk, with the host time the chunk arrived. */
  onLines(lines: string[], receivedAt: string): void;
  onStderr(chunk: string): void;
  onError(err: Error): void;
  /** Called once. `tail` is an unterminated last line, if the process exited mid-line. */
  onExit(code: number | null, signal: NodeJS.Signals | null, tail: string | null): void;
}

export class ChildCollector {
  readonly child: ChildProcessWithoutNullStreams;
  private readonly splitter = new LineSplitter();
  private exited = false;
  private waiters: Array<() => void> = [];

  constructor(child: ChildProcessWithoutNullStreams, h: CollectorHandlers) {
    this.child = child;
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (this.exited) return;
      h.onLines(this.splitter.push(chunk), new Date().toISOString());
    });
    child.stderr.on("data", (chunk: string) => h.onStderr(chunk));
    child.on("error", (err) => h.onError(err));
    child.on("close", (code, signal) => {
      if (this.exited) return;
      this.exited = true;
      h.onExit(code, signal, this.splitter.takeTail());
      const w = this.waiters;
      this.waiters = [];
      w.forEach((f) => f());
    });
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  get hasExited(): boolean {
    return this.exited;
  }

  /** SIGTERM, then SIGKILL after `graceMs`. Resolves when the process has closed. */
  kill(graceMs: number): Promise<void> {
    if (this.exited) return Promise.resolve();
    return new Promise((resolve) => {
      const kill = setTimeout(() => this.child.kill("SIGKILL"), graceMs);
      this.waiters.push(() => {
        clearTimeout(kill);
        resolve();
      });
      this.child.kill("SIGTERM");
    });
  }

  killNow() {
    if (!this.exited) this.child.kill("SIGKILL");
  }
}
