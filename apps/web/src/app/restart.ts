/** Wording of the "agent restarted" banner (pure, tested). */
import type { AgentRestartNotice } from "./state.ts";

const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString();
};

export function restartBannerText(n: AgentRestartNotice): { headline: string; details: string[] } {
  const restarted = n.previousStartedAt !== null || n.tokenChanged;
  const headline = restarted
    ? `The agent restarted at ${time(n.startedAt)}${n.tokenChanged ? " with a new token. This page picked up the new token and reconnected" : " and this page reconnected"}.`
    : `The agent started at ${time(n.startedAt)} after a previous agent stopped without closing its captures.`;
  const details: string[] = [];
  if (n.recoveredSessions.length > 0) {
    details.push(
      `${n.recoveredSessions.length} capture${n.recoveredSessions.length === 1 ? " was" : "s were"} still running when the previous agent stopped (crash or kill). ` +
        (n.recoveredSessions.some((r) => r.previousStatus === "paused")
          ? "They are closed as aborted at their last stored line (a paused one where its pause began); nothing logged after that is in them. Session history is kept."
          : "They are closed as aborted at their last stored line; nothing logged after that is in them. Session history is kept."),
    );
    if (n.recoveredSessions.some((r) => r.platform === "android")) {
      details.push("Android: the Firebase log tags are restored as soon as the phone is connected (Change device on the Live debugger lists pending restores).");
    }
  }
  if (restarted && n.recoveredSessions.length === 0) details.push("Any capture that was running was stopped by the agent before it exited. Start a new capture to continue.");
  return { headline, details };
}
