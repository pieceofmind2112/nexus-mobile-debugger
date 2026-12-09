/**
 * Milestone 18: "Report…" on the Session Timeline, each saved run, the Compare
 * page and the Sequences test. Disabled while the capture runs, as Save run… is.
 */
import { href } from "../../app/route.ts";
import { Icon } from "../../components/icons.tsx";
import { Button } from "../../components/ui.tsx";
import { STOP_TO_REPORT } from "./model.ts";

const SHAPE = {
  sm: "min-h-[28px] gap-1.5 rounded-md px-2.5 py-1 text-[12px]",
  md: "min-h-[38px] gap-2 rounded-[7px] px-[13px] py-2 text-[14px]",
};

export function ReportLink({
  sessionId,
  capturing,
  sequence = null,
  against = null,
  size = "sm",
}: {
  sessionId: string;
  capturing: boolean;
  sequence?: string | null;
  against?: string | null;
  size?: "sm" | "md";
}) {
  if (capturing) {
    return (
      <Button size={size} icon="file" disabled title={STOP_TO_REPORT}>
        Report…
      </Button>
    );
  }
  return (
    <a
      href={href.report(sessionId, { sequence, against })}
      title="A QA report of this capture, to save as a PDF"
      className={`inline-flex items-center justify-center border border-line-strong bg-control font-semibold whitespace-nowrap text-ink hover:bg-hover ${SHAPE[size]}`}
    >
      <Icon name="file" size={size === "md" ? 16 : 14} />
      Report…
    </a>
  );
}
