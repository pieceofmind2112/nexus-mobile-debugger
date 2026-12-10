/**
 * Milestone 20: the printable QA pass report: a summary that compares the
 * captures, then each capture's M18 report body on its own pages. Always in
 * the light theme. Every captured value is a text node; status colours always
 * come with a word.
 */
import type { MouseEvent } from "react";
import { plural } from "../../lib/plural.ts";
import type { Tone } from "./model.ts";
import type { PassReportModel } from "./pass.ts";
import { Heading, Name, RedactionFooter, ReportBody, ReportHeader, ReviewerBlock, StatsBlock } from "./ReportDocument.tsx";

const TEXT: Record<Tone, string> = { error: "text-error", warn: "text-warn", info: "text-info", ok: "text-ok", neutral: "text-sub" };
const th = "py-1 pr-2 align-bottom font-semibold";

/** An in-page link to a capture's section: scrolls on screen (the hash is the app's route), a PDF link in print. */
function SectionLink({ anchor, children }: { anchor: string; children: string }) {
  const go = (e: MouseEvent<HTMLAnchorElement>) => {
    e.preventDefault();
    document.getElementById(anchor)?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  return (
    <a href={`#${anchor}`} onClick={go} className="nx-page-ref text-accent-ink hover:underline">
      {children}
    </a>
  );
}

export function PassDocument({ model: m }: { model: PassReportModel }) {
  const wide = m.columns.length > 4;
  return (
    <article data-theme="light" className="nx-report nx-pass mx-auto max-w-[860px] rounded-xl border border-line bg-surface px-10 py-9 text-[12.5px] leading-[1.5] text-ink shadow-card" aria-label="QA pass report">
      <section aria-label="Pass summary">
        <header className="nx-avoid-break">
          <p className="text-[10px] font-bold tracking-[1.65px] text-muted uppercase">Nexus Mobile</p>
          <h1 className="mt-1 text-[24px] leading-tight font-semibold tracking-[-0.8px]">{m.title}</h1>
          <p className="mt-0.5 text-[15px] break-words text-sub">{m.name}</p>
          <dl className="mt-4 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
            <dt className="text-muted">Covers</dt>
            <dd className="nx-wrap min-w-0 font-medium">{m.covers}</dd>
            <dt className="text-muted">Captures</dt>
            <dd className="font-medium">{m.captures.length}</dd>
            <dt className="text-muted">Earliest start</dt>
            <dd className="font-medium">{m.span.start}</dd>
            <dt className="text-muted">Latest end</dt>
            <dd className="font-medium">{m.span.end}</dd>
            <dt className="text-muted">Redaction</dt>
            <dd className={m.redaction.on ? "font-medium" : "font-semibold text-error"}>
              {m.redaction.on ? "On: identifiers replaced the same way in every capture (rules and counts at the end)" : "Off: identifiers as logged"}
            </dd>
          </dl>
          <p className="mt-3 text-[11.5px] text-muted">{m.generated}</p>
        </header>

        <ReviewerBlock reviewer={m.reviewer} />
        <p className="nx-avoid-break mt-4 rounded-md border border-info-line bg-info-soft px-3 py-2 text-[12px] text-ink">{m.disclaimer}</p>

        <Heading count={plural(m.captures.length, "capture")}>Captures</Heading>
        <table className="w-full table-fixed border-collapse text-left text-[11px]">
          <colgroup>
            <col className="w-[17%]" />
            <col className="w-[14%]" />
            <col className="w-[15%]" />
            <col className="w-[7%]" />
            <col className="w-[5%]" />
            <col className="w-[7%]" />
            <col className="w-[8%]" />
            <col className="w-[10%]" />
            <col className="w-[9%]" />
            <col className="w-[8%]" />
          </colgroup>
          <thead>
            <tr className="border-b border-line text-[10.5px] text-muted">
              <th className={th}>Capture</th>
              <th className={th}>Device</th>
              <th className={th}>App and version</th>
              <th className={`${th} text-right`}>Events</th>
              <th className={`${th} text-right`}>Fail</th>
              <th className={`${th} text-right`}>Warning</th>
              <th className={`${th} text-right`}>Not checkable</th>
              <th className={th}>Sequences</th>
              <th className={th}>Differences</th>
              <th className="py-1 align-bottom font-semibold">QA</th>
            </tr>
          </thead>
          <tbody>
            {m.captures.map((c, i) => (
              <tr key={c.anchor} className="nx-avoid-break border-b border-line align-top">
                <td className="nx-wrap py-1.5 pr-2">
                  <span className="text-muted">{i + 1}. </span>
                  <SectionLink anchor={c.anchor}>{c.label}</SectionLink>
                </td>
                <td className="nx-wrap py-1.5 pr-2">{c.device}</td>
                <td className="nx-wrap py-1.5 pr-2">
                  <span className="font-mono text-[10.5px]">
                    <Name text={c.app} />
                  </span>{" "}
                  {c.version}
                </td>
                <td className="py-1.5 pr-2 text-right tabular-nums">{c.events.toLocaleString("en-US")}</td>
                <td className={`py-1.5 pr-2 text-right tabular-nums ${c.fail > 0 ? "font-semibold text-error" : ""}`}>{c.fail}</td>
                <td className={`py-1.5 pr-2 text-right tabular-nums ${c.warning > 0 ? "font-semibold text-warn" : ""}`}>{c.warning}</td>
                <td className={`py-1.5 pr-2 text-right tabular-nums ${c.notCheckable > 0 ? "font-semibold text-info" : ""}`}>{c.notCheckable}</td>
                <td className="nx-wrap py-1.5 pr-2">{c.sequences}</td>
                <td className="nx-wrap py-1.5 pr-2">{c.differences}</td>
                <td className="nx-wrap py-1.5">{c.qaSource}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <Heading count={`${plural(m.coverage.rows.length, "event name")} · ${plural(m.coverage.gaps, "gap")} · ${m.coverage.differs} with differing statuses`}>Event coverage</Heading>
        <p className="nx-keep-next mb-2 text-[11.5px] text-sub">
          Each cell: the events logged with that name, and their worst QA status. Names missing from a capture (shaded) come first, then names whose status differs.
          {m.coverage.crossAppNote && <> {m.coverage.crossAppNote}</>}
        </p>
        <table className={`w-full table-fixed border-collapse text-left ${wide ? "text-[10px]" : "text-[11px]"}`}>
          <colgroup>
            <col className={wide ? "w-[19%]" : m.columns.length > 3 ? "w-[24%]" : "w-[30%]"} />
            {m.columns.map((c) => (
              <col key={c} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-line text-[10.5px] text-muted">
              <th className={th}>Event</th>
              {m.columns.map((c) => (
                <th key={c} className={`${th} nx-wrap`}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {m.coverage.rows.map((r) => (
              <tr key={r.eventName} className="nx-avoid-break border-b border-line align-top">
                <td className="nx-wrap py-1 pr-2 font-mono">
                  <Name text={r.eventName} />
                </td>
                {r.cells.map((c, i) => (
                  <td key={i} className={`py-1 pr-2 whitespace-nowrap ${c.gap ? "bg-warn-soft font-medium text-warn italic" : c.status === null ? "text-muted italic" : TEXT[c.tone]}`}>
                    {c.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>

        <Heading count={plural(m.recurring.rows.length, "finding")}>Recurring findings</Heading>
        <p className="nx-keep-next mb-2 text-[11.5px] text-sub">Findings that occur in two or more captures. {m.recurring.text}</p>
        {m.recurring.rows.length > 0 && (
          <table className="w-full table-fixed border-collapse text-left text-[11px]">
            <colgroup>
              <col className="w-[22%]" />
              <col className="w-[12%]" />
              <col className="w-[48%]" />
              <col className="w-[9%]" />
              <col className="w-[9%]" />
            </colgroup>
            <thead>
              <tr className="border-b border-line text-[10.5px] text-muted">
                <th className={th}>Event</th>
                <th className={th}>Status</th>
                <th className={th}>Finding</th>
                <th className={`${th} text-right`}>Captures</th>
                <th className="py-1 text-right align-bottom font-semibold">Events</th>
              </tr>
            </thead>
            <tbody>
              {m.recurring.rows.map((f) => (
                <tr key={`${f.eventName}|${f.status}|${f.text}`} className="nx-avoid-break border-b border-line align-top">
                  <td className="nx-wrap py-1 pr-2 font-mono">
                    <Name text={f.eventName} />
                  </td>
                  <td className={`py-1 pr-2 font-semibold ${f.status === "fail" ? "text-error" : f.status === "warning" ? "text-warn" : "text-info"}`}>{f.statusLabel}</td>
                  <td className="nx-wrap py-1 pr-2">{f.text}</td>
                  <td className="py-1 pr-2 text-right tabular-nums">
                    {f.captures} of {m.captures.length}
                  </td>
                  <td className="py-1 text-right tabular-nums">{f.events}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {m.sequencesAcross && (
          <>
            <Heading count={plural(m.sequencesAcross.rows.length, "sequence")}>Sequences across captures</Heading>
            <p className="nx-keep-next mb-2 text-[11.5px] text-sub">{m.sequencesAcross.note}</p>
            <table className={`w-full table-fixed border-collapse text-left ${wide ? "text-[10px]" : "text-[11px]"}`}>
              <colgroup>
                <col className={wide ? "w-[19%]" : "w-[26%]"} />
                {m.columns.map((c) => (
                  <col key={c} />
                ))}
              </colgroup>
              <thead>
                <tr className="border-b border-line text-[10.5px] text-muted">
                  <th className={th}>Sequence</th>
                  {m.columns.map((c) => (
                    <th key={c} className={`${th} nx-wrap`}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {m.sequencesAcross.rows.map((r) => (
                  <tr key={r.name} className="nx-avoid-break border-b border-line align-top">
                    <td className="nx-wrap py-1 pr-2 font-semibold">{r.name}</td>
                    {r.cells.map((c, i) => (
                      <td key={i} className={`nx-wrap py-1 pr-2 ${c.tone === "neutral" ? "text-muted italic" : TEXT[c.tone]}`}>
                        {c.text}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

      </section>

      {m.sections.map((s, i) => (
        <section key={s.anchor} className="nx-pass-section mt-12 border-t-2 border-line-strong pt-8" aria-labelledby={s.anchor}>
          <ReportHeader m={s.report} capture={{ index: i + 1, of: m.sections.length, id: s.anchor }} />
          <StatsBlock m={s.report} disclaimer={false} />
          <ReportBody m={s.report} level={3} />
        </section>
      ))}

      {/* Once for the pass: the rules applied and every replacement, across all captures. */}
      <RedactionFooter redaction={m.redaction} generated={m.generated} />
    </article>
  );
}
