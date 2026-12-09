/**
 * Count text: "1 event", "2 events", "1 rejected event", "1 diagnostic",
 * "1,234 raw log lines". Moved from features/sessions/summary.ts in
 * Milestone 15 and used for every "{count} things" text in the UI.
 */
export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
}
