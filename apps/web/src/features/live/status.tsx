/** Capture state as the hero pill and as a compact badge. The text always names the state. */
import type { SessionStatus } from "@nexus-mobile/event-engine/protocol";
import { Badge, StatusPill, type Tone } from "../../components/ui.tsx";

type PillTone = Exclude<Tone, "live" | "neutral">;

export function capturePill(state: SessionStatus | null): { tone: PillTone; label: string; title: string; pulse?: boolean } | null {
  switch (state) {
    case "running":
      return { tone: "ok", label: "Live capture", title: "The device collector is running; events are stored as they are logged.", pulse: true };
    case "paused":
      return { tone: "info", label: "Paused", title: "The collector is stopped. Nothing logged while paused is stored. Resume continues in the same session." };
    case "starting":
      return { tone: "info", label: "Starting", title: "Starting the collector." };
    case "restarting":
      return { tone: "info", label: "Restarting", title: "The collector exited; the agent is restarting it in the same session." };
    case "stopping":
      return { tone: "info", label: "Stopping", title: "Stopping the collector and restoring the device's settings." };
    case "device_disconnected":
      return { tone: "slate", label: "Device disconnected", title: "The device is gone; the capture resumes when it is back." };
    case "stopped":
      return { tone: "slate", label: "Ended", title: "The capture was stopped." };
    case "aborted":
      return { tone: "warn", label: "Ended · aborted", title: "The agent exited without stopping this capture; it was closed at its last stored line." };
    case "failed":
      return { tone: "error", label: "Ended · failed", title: "The capture failed." };
    default:
      return null;
  }
}

export function CapturePill({ state }: { state: SessionStatus | null }) {
  const p = capturePill(state);
  if (!p) return <StatusPill tone="slate">Not capturing</StatusPill>;
  return (
    <StatusPill tone={p.tone} title={p.title} pulse={p.pulse}>
      {p.label}
    </StatusPill>
  );
}

/** Compact badge for lists (device list, capture details). */
export function CaptureBadge({ state }: { state: SessionStatus | string | null }) {
  const p = capturePill(state as SessionStatus | null);
  if (!p) return <Badge>idle</Badge>;
  return (
    <Badge tone={p.tone} title={p.title}>
      {p.label}
    </Badge>
  );
}
