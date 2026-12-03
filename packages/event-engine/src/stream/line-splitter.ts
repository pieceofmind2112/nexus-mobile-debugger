/** Shared by every collector: arbitrary stdout chunks -> complete lines. */

/** Splits arbitrary text chunks into complete lines. Keeps the unterminated tail. */
export class LineSplitter {
  private tail = "";

  push(chunk: string): string[] {
    const text = this.tail + chunk;
    const parts = text.split("\n");
    this.tail = parts.pop() ?? "";
    return parts.map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  }

  /** The unterminated tail (e.g. when the process exits mid-line); clears it. */
  takeTail(): string | null {
    const t = this.tail;
    this.tail = "";
    return t === "" ? null : t;
  }
}
