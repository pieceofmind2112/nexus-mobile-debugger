/**
 * Minimal event panel. The full Event Inspector (raw evidence, diffs, rules)
 * is Milestone 3. Every value is the exact logged text rendered as text; a type
 * stays "unknown" unless a typed source supplied it.
 */
import type { NormalizedEvent } from "@ga4md/event-engine/protocol";
import { Badge } from "../../components/ui.tsx";
import { deviceTime } from "./format.ts";

export function EventPanel({ event: e }: { event: NormalizedEvent | null }) {
  if (!e) {
    return (
      <div className="p-4 text-neutral-500">
        <p>Select an event to see its parameters.</p>
        <p className="mt-2 text-[12px]">
          Use <span className="font-mono">↑</span>/<span className="font-mono">↓</span> in the list to move between events.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <h2 className="font-mono text-base break-all text-neutral-100">{e.eventName}</h2>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-neutral-500">
          <span className="font-mono">{deviceTime(e)}</span>
          {e.eventShortName && <span className="font-mono">({e.eventShortName})</span>}
          {e.origin && <Badge>origin {e.origin}</Badge>}
          <Badge>confidence {e.capture.confidence}</Badge>
        </div>
      </div>

      {e.warnings.length > 0 && (
        <section>
          <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-amber-400 uppercase">Parse warnings</h3>
          <ul className="flex flex-col gap-1">
            {e.warnings.map((w, i) => (
              <li key={i} className="rounded border border-amber-900/60 bg-amber-950/30 px-2 py-1 text-[12px] break-words text-amber-200">
                {w}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Parameters ({e.parameters.length})</h3>
        {e.parameters.length === 0 ? (
          <p className="text-neutral-500">No parameters were logged.</p>
        ) : (
          <table className="w-full table-fixed text-[12px]">
            <colgroup>
              <col className="w-[38%]" />
              <col />
              <col className="w-[70px]" />
            </colgroup>
            <tbody>
              {e.parameters.map((p, i) => (
                <tr key={`${p.name}-${i}`} className="border-b border-neutral-900 align-top">
                  <td className="py-1 pr-2 font-mono break-all text-neutral-300">
                    {p.name}
                    {p.shortName && <span className="block text-[10px] text-neutral-600">{p.shortName}</span>}
                  </td>
                  <td className="py-1 pr-2 font-mono break-all whitespace-pre-wrap text-neutral-100">{p.rawValue}</td>
                  <td className="py-1 text-right">
                    <Badge tone={p.type === "unknown" ? "neutral" : "info"} title={p.typeSource === "upload_batch" ? "Type from an upload batch dump" : "Type not stated by the log text"}>
                      {p.type}
                    </Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-[11px] text-neutral-600">
          Values are the exact logged text. On Android they are listed in Bundle order, not the order the app set them.
        </p>
      </section>

      <section>
        <h3 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Capture</h3>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
          <dt className="text-neutral-500">App</dt>
          <dd className="font-mono break-all">
            {e.app.packageName}
            {e.app.versionName ? ` ${e.app.versionName}` : ""}
          </dd>
          <dt className="text-neutral-500">Device</dt>
          <dd>
            {e.device.model ?? e.device.id} {e.device.osVersion ?? ""}
          </dd>
          <dt className="text-neutral-500">Device time</dt>
          <dd className="font-mono break-all">{e.timestamps.deviceText}</dd>
          <dt className="text-neutral-500">Received</dt>
          <dd className="font-mono">{e.timestamps.received}</dd>
          <dt className="text-neutral-500">Source</dt>
          <dd>
            {e.capture.recordKind}, attribution {e.capture.attribution}, parser {e.capture.parserVersion}
          </dd>
          <dt className="text-neutral-500">Raw records</dt>
          <dd className="font-mono">{e.capture.rawRecordIds.join(", ")}</dd>
          <dt className="text-neutral-500">Event id</dt>
          <dd className="font-mono break-all">{e.id}</dd>
        </dl>
      </section>

      <p className="rounded border border-neutral-800 px-2 py-1.5 text-[11px] text-neutral-500">
        This is the local device log. It shows the SDK logged the event; it does not prove GA4 received or accepted it. The full inspector with raw evidence lines arrives in
        Milestone 3.
      </p>
    </div>
  );
}
