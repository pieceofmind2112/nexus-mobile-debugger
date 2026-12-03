/**
 * QA Rules (spec §6E): one rule set per app package, edited as JSON with
 * validation as you type, a plain-language summary, and import/export of rule
 * files. Saving sends the revision the edit started from; the agent refuses a
 * stale one, so two editors cannot overwrite each other.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { QA_CHECK_LABELS, type RuleSet, type RuleSetList, type StoredRuleSet } from "@ga4md/event-engine/protocol";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Button } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { downloadText } from "../export/download.ts";
import { checkRulesText, formatRules, rulesFileName, rulesFromFile, ruleSummary, withEventRule } from "./model.ts";
import { draftRuleStore, useRules } from "./useRules.ts";

export function RulesPage({ app, recentPackages }: { app: string | null; recentPackages: () => string[] }) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl p-4">{app ? <RulesEditor key={app} app={app} /> : <AppPicker recentPackages={recentPackages} />}</div>
    </div>
  );
}

function AppPicker({ recentPackages }: { recentPackages: () => string[] }) {
  const api = useApi();
  const streamApp = useApp((s) => s.stream.byId.values().next().value?.app.packageName ?? null);
  const typedApp = useApp((s) => s.packageName);
  const [list, setList] = useState<RuleSetList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    api.ruleSets().then(setList, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [api]);
  const saved = list?.ruleSets ?? [];
  const others = [...new Set([streamApp, typedApp, ...recentPackages()].filter((x): x is string => !!x))].filter((a) => !saved.some((r) => r.appIdentifier === a));
  return (
    <>
      <h1 className="text-[15px] font-semibold text-neutral-100">QA Rules</h1>
      <p className="mt-1 max-w-3xl text-[12px] text-neutral-400">
        Rules are kept per app (Android package or iOS bundle ID) on this computer. Choose an app to edit its rules. An app without saved rules uses the defaults: only the duplicate-event heuristic, as a warning.
      </p>
      {error && (
        <p role="alert" className="mt-2 text-red-300">
          Could not list saved rules: {error}
        </p>
      )}
      <h2 className="mt-4 mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Apps with saved rules</h2>
      {saved.length === 0 ? (
        <p className="text-[12px] text-neutral-500">{list ? "None yet." : "Loading…"}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {saved.map((r) => (
            <li key={r.appIdentifier} className="flex items-center gap-2 text-[12.5px]">
              <a href={href.rules(r.appIdentifier)} className="font-mono text-sky-400 hover:underline">
                {r.appIdentifier}
              </a>
              <span className="text-neutral-500">
                rev {r.revision} · {r.eventRules} event rule{r.eventRules === 1 ? "" : "s"} · saved {r.updatedAt}
              </span>
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <>
          <h2 className="mt-4 mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">Recent apps (default rules)</h2>
          <ul className="flex flex-wrap gap-2">
            {others.map((a) => (
              <li key={a}>
                <a href={href.rules(a)} className="font-mono text-[12.5px] text-sky-400 hover:underline">
                  {a}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      <form
        className="mt-4 flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (typed.trim()) window.location.hash = href.rules(typed.trim());
        }}
      >
        <input
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="com.example.app"
          aria-label="App package or bundle ID"
          spellCheck={false}
          className="w-72 rounded border border-neutral-700 bg-neutral-950 px-2 py-1 font-mono text-[12px]"
        />
        <Button type="submit" disabled={!typed.trim()}>
          Open rules
        </Button>
      </form>
    </>
  );
}

type Notice = { tone: "info" | "warn" | "error" | "ok"; text: string } | null;

function RulesEditor({ app }: { app: string }) {
  const api = useApi();
  const rules = useRules(app);
  const draft = useSyncExternalStore(draftRuleStore.subscribe, draftRuleStore.get);
  const [text, setText] = useState<string | null>(null);
  /** The revision the editor text started from (null: no saved rules). */
  const [base, setBase] = useState<{ revision: number | null; text: string } | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState<null | "save" | "delete">(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const stored: StoredRuleSet | null = rules.state === "ok" ? rules.data : null;

  // First load: the editor starts from what is saved (or the defaults).
  if (stored && base === null) {
    const t = formatRules(stored.ruleSet);
    setBase({ revision: stored.revision, text: t });
    setText(t);
  }
  const current = text ?? "";
  const dirty = base !== null && current !== base.text;
  const check = useMemo(() => checkRulesText(current, app), [current, app]);
  const changedElsewhere = stored !== null && base !== null && stored.revision !== base.revision;

  // A rule started from an event in the Inspector: add it to the editor once (not saved).
  const [handledDraft, setHandledDraft] = useState<typeof draft>(null);
  if (draft && draft !== handledDraft && draft.app === app && base !== null) {
    setHandledDraft(draft);
    const c = checkRulesText(current, app);
    const startFrom: RuleSet | null = c.ok ? c.value : (stored?.ruleSet ?? null);
    if (startFrom) {
      const { ruleSet, replaced } = withEventRule(startFrom, draft.rule);
      setText(formatRules(ruleSet));
      setNotice({
        tone: "info",
        text: `${replaced ? "Replaced the" : "Added a"} draft rule for ${draft.rule.eventName} from event ${draft.fromEventId}: every parameter it logged is marked required. Edit it, then Save. Nothing is saved yet.`,
      });
    }
  }
  // Consumed: clear it so coming back to this page does not add it again.
  useEffect(() => {
    if (handledDraft && draftRuleStore.get() === handledDraft) draftRuleStore.set(null);
  }, [handledDraft]);

  const save = async () => {
    if (!check.ok || base === null) return;
    setBusy("save");
    setNotice(null);
    try {
      const saved = await api.saveRules(app, check.value, base.revision);
      const t = formatRules(saved.ruleSet);
      setBase({ revision: saved.revision, text: t });
      setText(t);
      setNotice({ tone: "ok", text: `Saved as revision ${saved.revision}. Findings everywhere now use these rules.` });
    } catch (e) {
      if (e instanceof ApiError && e.code === "rules_changed") {
        setNotice({ tone: "error", text: "Not saved: the rules were changed elsewhere since you loaded them. Copy your edit, Reload saved rules, and apply it again." });
      } else {
        setNotice({ tone: "error", text: `Not saved: ${e instanceof Error ? e.message : String(e)}` });
      }
    } finally {
      setBusy(null);
    }
  };

  const reloadSaved = () => {
    if (!stored) return;
    const t = formatRules(stored.ruleSet);
    setBase({ revision: stored.revision, text: t });
    setText(t);
    setNotice(null);
  };

  const remove = async () => {
    setBusy("delete");
    try {
      await api.deleteRules(app);
      setBase(null);
      setText(null);
      setConfirmDelete(false);
      setNotice({ tone: "ok", text: "Saved rules deleted. This app now uses the defaults." });
    } catch (e) {
      setNotice({ tone: "error", text: `Not deleted: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const importFile = async (f: File) => {
    const r = rulesFromFile(await f.text());
    if (!r.ok) {
      setNotice({ tone: "error", text: `${f.name} was not loaded: ${r.issues.slice(0, 3).join("; ")}` });
      return;
    }
    const other = r.ruleSet.appIdentifier !== app ? r.ruleSet.appIdentifier : null;
    setText(formatRules({ ...r.ruleSet, appIdentifier: app }));
    setNotice({
      tone: other ? "warn" : "info",
      text: `Loaded ${r.source} from ${f.name} into the editor${other ? `. They were written for ${other}; appIdentifier is now ${app}` : ""}. Nothing is saved until you Save.`,
    });
  };

  if (rules.state === "error") {
    return (
      <p role="alert" className="text-red-300">
        Could not read the rules for {app}: {rules.message}
      </p>
    );
  }
  if (base === null || text === null) return <p className="text-neutral-500">Loading rules for {app}…</p>;

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <a href={href.rules()} className="text-[12px] text-sky-400 hover:underline">
          ← QA Rules
        </a>
        <h1 className="font-mono text-[15px] text-neutral-100">{app}</h1>
        {stored?.stored ? <Badge tone="info">saved rev {stored.revision}</Badge> : <Badge>defaults (not saved)</Badge>}
        {dirty && <Badge tone="warn">unsaved changes</Badge>}
        {check.ok ? <Badge tone="ok">valid</Badge> : <Badge tone="error">invalid</Badge>}
      </div>
      {changedElsewhere && (
        <div role="status" className="mt-2 flex items-center gap-2 rounded border border-amber-800 bg-amber-950/40 px-2 py-1.5 text-[12px] text-amber-200">
          <span className="flex-1">
            The saved rules changed (now {stored?.stored ? `revision ${stored.revision}` : "deleted"}) since this editor loaded them. Saving will be refused until you reload them.
          </span>
          <Button onClick={reloadSaved}>Reload saved rules{dirty ? " (discards your edit)" : ""}</Button>
        </div>
      )}
      {notice && (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          className={`mt-2 rounded border px-2 py-1.5 text-[12px] ${
            notice.tone === "error"
              ? "border-red-900 bg-red-950/50 text-red-200"
              : notice.tone === "warn"
                ? "border-amber-800 bg-amber-950/40 text-amber-200"
                : notice.tone === "ok"
                  ? "border-emerald-900 bg-emerald-950/40 text-emerald-200"
                  : "border-sky-900 bg-sky-950/40 text-sky-200"
          }`}
        >
          {notice.text}
        </p>
      )}
      <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-label="Rule set JSON" className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <Button kind="primary" disabled={!check.ok || !dirty || busy !== null || changedElsewhere} onClick={() => void save()}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
            <Button disabled={!dirty} onClick={() => (setText(base.text), setNotice(null))}>
              Revert
            </Button>
            <Button disabled={!check.ok} onClick={() => check.ok && setText(formatRules(check.value))}>
              Format
            </Button>
            <Button disabled={!check.ok} onClick={() => check.ok && downloadText(rulesFileName(app), formatRules(check.value), "application/json")} title="Save the rules in the editor as a ga4md.rules file">
              Export rules file
            </Button>
            <Button onClick={() => fileRef.current?.click()} title="Load a ga4md.rules file, or the rules a session export was made with, into the editor">
              Import file…
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void importFile(f);
              }}
            />
            {stored?.stored &&
              (confirmDelete ? (
                <>
                  <Button kind="danger" disabled={busy !== null} onClick={() => void remove()}>
                    {busy === "delete" ? "Deleting…" : "Confirm: delete saved rules"}
                  </Button>
                  <Button kind="ghost" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button kind="ghost" className="ml-auto" onClick={() => setConfirmDelete(true)}>
                  Delete saved rules…
                </Button>
              ))}
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            spellCheck={false}
            aria-label={`QA rules for ${app} (JSON)`}
            aria-invalid={!check.ok}
            className="h-[60vh] w-full resize-y rounded border border-neutral-700 bg-neutral-950 p-2 font-mono text-[12px] leading-[1.45] text-neutral-100"
          />
          {!check.ok && (
            <ul role="alert" className="mt-1 flex flex-col gap-0.5 text-[12px] text-red-300">
              {check.issues.map((i, k) => (
                <li key={k} className="font-mono break-all">
                  {i}
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="min-w-0 text-[12px]">
          <h2 className="mb-1 text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">What these rules check</h2>
          {check.ok ? (
            <ul className="flex list-disc flex-col gap-0.5 pl-4 text-neutral-300">
              {ruleSummary(check.value).map((l, i) => (
                <li key={i} className="break-words">
                  {l}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-neutral-500">Fix the errors to see the summary.</p>
          )}
          <Help />
        </aside>
      </div>
    </>
  );
}

function Help() {
  return (
    <div className="mt-4 flex flex-col gap-2 text-neutral-400">
      <h2 className="text-[11px] font-semibold tracking-wider text-neutral-400 uppercase">What each check can and cannot conclude</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-neutral-300">{QA_CHECK_LABELS.required}</dt>
        <dd>Fails when the event was logged without the parameter (name or short name).</dd>
        <dt className="text-neutral-300">{QA_CHECK_LABELS.type}</dt>
        <dd>
          Only when an upload batch dump stated the type. Verbose log text carries no types, so on Android captures this is usually <em>not checkable</em>: never a pass, never a fail.
        </dd>
        <dt className="text-neutral-300">{QA_CHECK_LABELS.text_format}</dt>
        <dd>What the exact logged text looks like. Android prints the number 3 and the text &quot;3&quot; the same way, so this says nothing about the type.</dd>
        <dt className="text-neutral-300">{QA_CHECK_LABELS.allowed_values}</dt>
        <dd>Exact match on the logged text (case-sensitive unless ignoreCase).</dd>
        <dt className="text-neutral-300">{QA_CHECK_LABELS.event_name}</dt>
        <dd>The whole name must match. SDK events (origin auto) are skipped unless checkAutoEvents.</dd>
        <dt className="text-neutral-300">{QA_CHECK_LABELS.items_structure}</dt>
        <dd>Only on items logged as a typed array. Android verbose logging has not been seen to log nested items, so on today&apos;s captures this is <em>not checkable</em>.</dd>
        <dt className="text-neutral-300">{QA_CHECK_LABELS.duplicate}</dt>
        <dd>A warning, never a failure: same name and identical parameters within the window. An app can log the same event twice on purpose.</dd>
      </dl>
      <p>
        No check flags a parameter for not being in these rules or not being a GA4 recommended parameter. A passing rule describes what the device logged; it does not prove GA4 received or
        accepted the event.
      </p>
    </div>
  );
}
