/**
 * Milestone 18: the printable QA report, rendered from the model. Always in
 * the light theme (`data-theme="light"` on screen; the page switches the root
 * to light while printing). Every captured value is a text node. Status
 * colours always come with a word, so a black-and-white print still reads.
 */
import type { ReactNode } from "react";
import { Badge, type Tone } from "../../components/ui.tsx";
import { plural } from "../../lib/plural.ts";
import { QA_STATUS_TONE, type ReportModel, type ReportNearMisses, type Tone as ReportTone } from "./model.ts";

const tone = (t: ReportTone): Tone => t;
const TEXT: Record<ReportTone, string> = { error: "text-error", warn: "text-warn", info: "text-info", ok: "text-ok", neutral: "text-ink" };

/**
 * A name that may break after its underscores (`cowz_world_` / `activity_complete`) or, for app
 * identifiers, its dots (`com.chickfila.` / `play`), never mid-word unless it must. Text only.
 */
export function Name({ text }: { text: string }) {
  const parts = text.split(/(?<=[_.])/);
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {p}
          {i < parts.length - 1 && <wbr />}
        </span>
      ))}
    </>
  );
}

/** The heading level of a report's own sections: h2 in a QA report, h3 inside a pass report's capture section. */
export type Level = 2 | 3;

export function Heading({ children, count, level = 2 }: { children: ReactNode; count?: ReactNode; level?: Level }) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <H className="nx-keep-next mt-8 mb-3 flex items-baseline gap-2 border-b border-line pb-1.5 text-[15px] font-semibold tracking-[-0.2px] text-ink">
      {children}
      {count !== undefined && <span className="text-[12px] font-normal text-muted">{count}</span>}
    </H>
  );
}

/** Milestone 19: a step's near misses: each event with its time, one line per failed condition (values already redacted). */
function NearMissBlock({ m }: { m: ReportNearMisses }) {
  const more = m.total - m.events.length;
  return (
    <div className="text-[11.5px] text-sub">
      <p className="font-semibold">Near misses ({m.total})</p>
      <ul className="pl-3">
        {m.events.map((e, i) => (
          <li key={i} className="nx-wrap">
            <span className="font-mono text-muted">{e.time ?? "—"}</span> <span className="font-mono">{e.eventName}</span>
            <ul className="pl-3">
              {e.lines.map((l, k) => (
                <li key={k} className="nx-wrap">
                  {l}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {more > 0 && <p>and {more} more</p>}
    </div>
  );
}

/**
 * The report's header: app, version, device, times. In a pass report
 * (`capture`) it heads the capture's section: "Capture 2 of 3" and the
 * capture's label as an h2; generated is printed once, on the summary.
 */
export function ReportHeader({ m, capture }: { m: ReportModel; capture?: { index: number; of: number; id?: string } }) {
  return (
    <header className="nx-avoid-break">
      {capture ? (
        <>
          <p className="text-[10px] font-bold tracking-[1.65px] text-muted uppercase">
            Capture {capture.index} of {capture.of}
          </p>
          <h2 id={capture.id} className="mt-1 text-[20px] leading-tight font-semibold tracking-[-0.6px] break-words">
            {m.subtitle}
          </h2>
        </>
      ) : (
        <>
          <p className="text-[10px] font-bold tracking-[1.65px] text-muted uppercase">Nexus Mobile</p>
          <h1 className="mt-1 text-[24px] leading-tight font-semibold tracking-[-0.8px]">{m.title}</h1>
          <p className="mt-0.5 text-[15px] break-words text-sub">{m.subtitle}</p>
        </>
      )}
      <dl className="mt-4 grid grid-cols-[max-content_minmax(0,1fr)_max-content_minmax(0,1fr)] gap-x-4 gap-y-1">
        {m.facts.map((f) => (
          <div key={f.label} className="contents">
            <dt className="text-muted">{f.label}</dt>
            <dd className="nx-wrap min-w-0 font-medium">{f.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[11.5px] text-muted">{capture ? m.qaSource : `${m.generated} · ${m.qaSource}`}</p>
    </header>
  );
}

/** The reviewer's verdict, labelled as theirs (left out without one). */
export function ReviewerBlock({ reviewer }: { reviewer: ReportModel["reviewer"] }) {
  if (!reviewer) return null;
  return (
    <section className="nx-avoid-break mt-5 rounded-lg border border-line-strong bg-soft p-4" aria-label="Reviewer's verdict">
      <p className="text-[10px] font-bold tracking-[1.1px] text-muted uppercase">Reviewer's verdict</p>
      <p className="mt-1 text-[17px] font-semibold">{reviewer.verdict}</p>
      <p className="text-sub">{reviewer.name ? `By ${reviewer.name}` : "Reviewer not named"}</p>
      {reviewer.notes && <p className="nx-wrap mt-2 whitespace-pre-wrap">{reviewer.notes}</p>}
    </section>
  );
}

/** The stat row and the summary lines; the disclaimer unless the pass report prints it once on its summary. */
export function StatsBlock({ m, disclaimer = true }: { m: ReportModel; disclaimer?: boolean }) {
  return (
    <section className="nx-avoid-break mt-5" aria-label="Summary">
      <ul className="grid grid-cols-6 overflow-hidden rounded-lg border border-line">
        {m.stats.map((s) => (
          <li key={s.label} className="border-r border-line p-2.5 last:border-r-0">
            <span className={`block text-[20px] leading-tight font-semibold ${TEXT[s.tone]}`}>{s.value}</span>
            <span className="block text-[11px] text-sub">{s.label}</span>
          </li>
        ))}
      </ul>
      {m.statLines.length > 0 && (
        <ul className="mt-2 text-sub">
          {m.statLines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {disclaimer && <p className="mt-2 rounded-md border border-info-line bg-info-soft px-3 py-2 text-[12px] text-ink">{m.disclaimer}</p>}
    </section>
  );
}

/** Events by name, the sequences, the comparison and the appendix: a report's body after its summary. */
export function ReportBody({ m, level = 2 }: { m: ReportModel; level?: Level }) {
  return (
    <>
      <Heading level={level} count={plural(m.byName.length, "event name")}>Events by name</Heading>
      <table className="w-full table-fixed border-collapse text-left">
        <colgroup>
          <col className="w-[26%]" />
          <col className="w-[7%]" />
          <col className="w-[17%]" />
          <col className="w-[50%]" />
        </colgroup>
        <thead>
          <tr className="border-b border-line text-[11px] text-muted">
            <th className="py-1 pr-3 font-semibold">Event</th>
            <th className="py-1 pr-3 text-right font-semibold">Count</th>
            <th className="py-1 pr-3 font-semibold">Status</th>
            <th className="py-1 font-semibold">Findings</th>
          </tr>
        </thead>
        <tbody>
          {m.byName.map((r) => (
            <tr key={r.eventName} className="nx-avoid-break border-b border-line align-top">
              <td className="nx-wrap py-1.5 pr-3 font-mono text-[12px]">
                <Name text={r.eventName} />
              </td>
              <td className="py-1.5 pr-3 text-right tabular-nums">{r.count}</td>
              <td className="py-1.5 pr-3">
                <Badge tone={tone(QA_STATUS_TONE[r.status])} className="whitespace-normal!">
                  {r.statusLabel}
                </Badge>
              </td>
              <td className="py-1.5">
                {r.findings.length === 0 ? (
                  <span className="text-muted">—</span>
                ) : (
                  <ul className="flex flex-col gap-0.5">
                    {r.findings.map((f) => (
                      <li key={`${f.status}|${f.text}`} className="nx-wrap">
                        <span className={`font-semibold ${f.status === "fail" ? "text-error" : f.status === "warning" ? "text-warn" : "text-info"}`}>{f.status === "not_checkable" ? "not checkable" : f.status}</span> {f.text}
                        {f.count > 1 && <span className="text-muted"> ×{f.count}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {m.sequences.length > 0 && (
        <>
          <Heading level={level} count={plural(m.sequences.length, "sequence")}>Sequences</Heading>
          {m.sequences.map((b) => (
            <section key={b.id} className="mb-5" aria-label={`Sequence ${b.name}`}>
              <div className="nx-avoid-break nx-keep-next">
                <h3 className="text-[13.5px] font-semibold">
                  {b.name} <span className="font-normal text-muted">· {b.mode} · {b.summary}</span>
                </h3>
                <ol className="mt-1 list-decimal pl-6 text-sub">
                  {b.steps.map((s, i) => (
                    <li key={i} className="nx-wrap">
                      {s}
                    </li>
                  ))}
                </ol>
              </div>
              {b.noAttempt && <p className="mt-2 text-error">{b.noAttempt}</p>}
              {b.noAttemptMisses.map((x) => (
                <div key={x.label} className="nx-avoid-break mt-1.5">
                  <p className="nx-wrap font-semibold">{x.label}</p>
                  <NearMissBlock m={x.nearMisses} />
                </div>
              ))}
              {b.attempts.map((a) => (
                <div key={a.index} className="nx-avoid-break mt-2 rounded-md border border-line p-2.5">
                  <p className="flex items-center gap-2 font-semibold">
                    Attempt {a.index} <Badge tone={a.status === "passed" ? "ok" : a.status === "failed" ? "error" : "neutral"}>{a.statusLabel}</Badge>
                  </p>
                  <ul className="mt-1 grid grid-cols-[minmax(0,1fr)_max-content_max-content] gap-x-4">
                    {a.steps.map((s, i) => (
                      <li key={i} className="contents">
                        <span className="nx-wrap">{s.label}</span>
                        <span className={s.status === "matched" ? "text-ok" : "text-error"}>{s.statusLabel}</span>
                        <span className="font-mono text-[11px] text-muted">{s.time ?? "—"}</span>
                        {s.nearMisses && (
                          <span className="col-span-3 mb-1 pl-3">
                            <NearMissBlock m={s.nearMisses} />
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                  {a.findings.length > 0 && (
                    <ul className="mt-1.5 list-disc pl-5 text-error">
                      {a.findings.map((f) => (
                        <li key={f} className="nx-wrap">
                          {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </section>
          ))}
        </>
      )}

      {m.comparison && (
        <>
          <Heading level={level} count={plural(m.comparison.total, "difference")}>Comparison with “{m.comparison.against}”</Heading>
          <div className="nx-avoid-break">
            {m.comparison.banner && <p className="mb-2 rounded-md border border-warn-line bg-warn-soft px-3 py-2">{m.comparison.banner}</p>}
            <p className="text-sub">
              {m.comparison.method} {m.comparison.volatile}
            </p>
            {m.comparison.counts.length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {m.comparison.counts.map((c) => (
                  <li key={c.label}>
                    <Badge tone={tone(c.tone)}>
                      {c.label}: {c.count}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-ok">No differences.</p>
            )}
          </div>
          {m.comparison.rows.length > 0 && (
            <table className="mt-3 w-full table-fixed border-collapse text-left">
              <colgroup>
                <col className="w-[17%]" />
                <col className="w-[23%]" />
                <col className="w-[18%]" />
                <col className="w-[21%]" />
                <col className="w-[21%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-line text-[11px] text-muted">
                  <th className="py-1 pr-2 font-semibold">Kind</th>
                  <th className="py-1 pr-2 font-semibold">Event</th>
                  <th className="py-1 pr-2 font-semibold">Parameter</th>
                  <th className="py-1 pr-2 font-semibold">Reference</th>
                  <th className="py-1 font-semibold">This run</th>
                </tr>
              </thead>
              <tbody>
                {m.comparison.rows.map((r, i) => (
                  <tr key={i} className="nx-avoid-break border-b border-line align-top">
                    <td className="py-1 pr-2">
                      <Badge tone={tone(r.tone)}>{r.kind}</Badge>
                      {r.version && <span className="ml-1 text-[11px] text-muted">version</span>}
                    </td>
                    <td className="nx-wrap py-1 pr-2 font-mono text-[11.5px]">
                      <Name text={r.event} />
                    </td>
                    {r.finding ? (
                      // A finding is a sentence, not a value: one wide cell in the text font.
                      <td colSpan={3} className="nx-wrap py-1 text-[12px]">
                        {r.before !== null && <p>Reference: {r.before}</p>}
                        {r.after !== null && <p>This run: {r.after}</p>}
                      </td>
                    ) : (
                      <>
                        <td className="nx-wrap py-1 pr-2 font-mono text-[11.5px]">{r.parameter ?? "—"}</td>
                        <td className="nx-wrap py-1 pr-2 font-mono text-[11.5px]">{r.before ?? "—"}</td>
                        <td className="nx-wrap py-1 font-mono text-[11.5px]">{r.after ?? "—"}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {m.comparison.more > 0 && <p className="mt-2 text-sub">And {plural(m.comparison.more, "more difference")}: open the Compare page for all of them.</p>}
        </>
      )}

      {m.appendix && (
        <>
          <Heading level={level} count={plural(m.appendix.total, "event")}>Appendix: every event</Heading>
          {m.appendix.note && <p className="mb-2 text-warn">{m.appendix.note}</p>}
          <ol className="flex flex-col gap-2">
            {m.appendix.events.map((e) => (
              <li key={e.n} className="nx-avoid-break border-b border-line pb-2">
                <p className="flex flex-wrap items-baseline gap-x-3">
                  <span className="text-muted tabular-nums">#{e.n}</span>
                  <span className="nx-wrap font-mono font-semibold">
                    <Name text={e.name} />
                  </span>
                  <span className="font-mono text-[11px] text-muted">{e.time}</span>
                </p>
                {e.parameters.length === 0 ? (
                  <p className="text-muted">No parameters.</p>
                ) : (
                  <table className="mt-1 w-full table-fixed border-collapse text-left font-mono text-[11px]">
                    <colgroup>
                      <col className="w-[30%]" />
                      <col className="w-[56%]" />
                      <col className="w-[14%]" />
                    </colgroup>
                    <tbody>
                      {e.parameters.map((p, i) => (
                        <tr key={i} className="align-top">
                          <td className="nx-wrap pr-2 text-sub">
                            {p.name}
                            {p.shortName && <span className="text-muted"> ({p.shortName})</span>}
                          </td>
                          <td className="nx-wrap pr-2 whitespace-pre-wrap text-ink">{p.rawValue}</td>
                          <td className="text-muted">{p.type}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </>
  );
}

/** The redaction line and when the report was generated. */
export function RedactionFooter({ redaction, generated }: { redaction: ReportModel["redaction"]; generated: string }) {
  return (
    <footer className="nx-avoid-break mt-8 border-t border-line pt-3 text-[11px]">
      <p className={redaction.on ? "text-sub" : "font-semibold text-error"}>{redaction.text}</p>
      <p className="mt-0.5 text-muted">{generated}</p>
    </footer>
  );
}

export function ReportDocument({ model: m }: { model: ReportModel }) {
  return (
    <article data-theme="light" className="nx-report mx-auto max-w-[860px] rounded-xl border border-line bg-surface px-10 py-9 text-[12.5px] leading-[1.5] text-ink shadow-card" aria-label="QA report">
      <ReportHeader m={m} />
      <ReviewerBlock reviewer={m.reviewer} />
      <StatsBlock m={m} />
      <ReportBody m={m} />
      <RedactionFooter redaction={m.redaction} generated={m.generated} />
    </article>
  );
}
