/**
 * QA Rules (spec §6E): one rule set per app package, edited as JSON with
 * validation as you type, a plain-language summary, and import/export of rule
 * files. Saving sends the revision the edit started from; the agent refuses a
 * stale one, so two editors cannot overwrite each other.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { QA_CHECK_LABELS, type RuleSet, type RuleSetList, type StoredRuleSet } from "@nexus-mobile/event-engine/protocol";
import { PageIntro } from "../../app/App.tsx";
import { useApi, useApp } from "../../app/context.tsx";
import { href } from "../../app/route.ts";
import { Badge, Banner, Button, Card, inputClass } from "../../components/ui.tsx";
import { ApiError } from "../../lib/api.ts";
import { downloadText } from "../export/download.ts";
import { checkRulesText, formatRules, rulesFileName, rulesFromFile, ruleSummary, withEventRule, withVolatileParameter } from "./model.ts";
import { draftRuleStore, useRules } from "./useRules.ts";

export function RulesPage({ app, recentPackages }: { app: string | null; recentPackages: () => string[] }) {
  return (
    <>{app ? <RulesEditor key={app} app={app} /> : <AppPicker recentPackages={recentPackages} />}</>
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
      <PageIntro
        page="Rules"
        title="QA rules"
        description="Rules are kept per app (Android package or iOS bundle ID) on this computer. An app without saved rules uses the defaults: only the duplicate-event heuristic, as a warning."
      />
      {error && (
        <div className="mb-4">
          <Banner tone="error">Could not list saved rules: {error}</Banner>
        </div>
      )}
      <Card title="Choose an app" icon="rules" bodyClassName="p-5">
      <h2 className="mb-1.5 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Apps with saved rules</h2>
      {saved.length === 0 ? (
        <p className="text-[12px] text-muted">{list ? "None yet." : "Loading…"}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {saved.map((r) => (
            <li key={r.appIdentifier} className="flex items-center gap-2 text-[12.5px]">
              <a href={href.rules(r.appIdentifier)} className="font-mono text-accent-ink hover:underline">
                {r.appIdentifier}
              </a>
              <span className="text-muted">
                rev {r.revision} · {r.eventRules} event rule{r.eventRules === 1 ? "" : "s"} · saved {r.updatedAt}
              </span>
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <>
          <h2 className="mt-5 mb-1.5 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">Recent apps (default rules)</h2>
          <ul className="flex flex-wrap gap-2">
            {others.map((a) => (
              <li key={a}>
                <a href={href.rules(a)} className="font-mono text-[12.5px] text-accent-ink hover:underline">
                  {a}
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      <form
        className="mt-5 flex items-center gap-2"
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
          className={`${inputClass} w-72 font-mono`}
        />
        <Button type="submit" disabled={!typed.trim()}>
          Open rules
        </Button>
      </form>
      </Card>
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
    if (startFrom && draft.kind === "event_rule") {
      const { ruleSet, replaced } = withEventRule(startFrom, draft.rule);
      setText(formatRules(ruleSet));
      setNotice({
        tone: "info",
        text: `${replaced ? "Replaced the" : "Added a"} draft rule for ${draft.rule.eventName} from event ${draft.fromEventId}: every parameter it logged is marked required. Edit it, then Save. Nothing is saved yet.`,
      });
    } else if (startFrom && draft.kind === "volatile") {
      const { ruleSet, added } = withVolatileParameter(startFrom, draft.parameter);
      setText(formatRules(ruleSet));
      setNotice({
        tone: "info",
        text: added
          ? `Added ${draft.parameter} to comparison.volatileParameters: run comparisons of this app will skip its value changes unless you include volatile parameters. Save to apply it. Nothing is saved yet.`
          : `${draft.parameter} is already in comparison.volatileParameters.`,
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
      <>
        <PageIntro page="Rules" title={<span className="font-mono text-[clamp(22px,2vw,30px)] tracking-[-0.6px] break-all">{app}</span>} description="QA rules for this app." />
        <Banner tone="error">
          Could not read the rules for {app}: {rules.message}
        </Banner>
      </>
    );
  }
  if (base === null || text === null) return <p className="text-muted">Loading rules for {app}…</p>;

  return (
    <>
      <PageIntro
        page="Rules"
        title={<span className="font-mono text-[clamp(22px,2vw,30px)] tracking-[-0.6px] break-all">{app}</span>}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {stored?.stored ? <Badge tone="info">saved rev {stored.revision}</Badge> : <Badge>defaults (not saved)</Badge>}
            {dirty && <Badge tone="warn">unsaved changes</Badge>}
            {check.ok ? <Badge tone="ok">valid</Badge> : <Badge tone="error">invalid</Badge>}
          </span>
        }
        actions={
          <a href={href.rules()} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line-strong bg-control px-3.5 text-[13px] font-medium text-ink hover:bg-hover">
            All apps
          </a>
        }
      />
      {changedElsewhere && (
        <div className="mb-3">
          <Banner tone="warn" actions={<Button onClick={reloadSaved}>Reload saved rules{dirty ? " (discards your edit)" : ""}</Button>}>
            The saved rules changed (now {stored?.stored ? `revision ${stored.revision}` : "deleted"}) since this editor loaded them. Saving will be refused until you reload them.
          </Banner>
        </div>
      )}
      {notice && (
        <div className="mb-3">
          <Banner tone={notice.tone}>{notice.text}</Banner>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section aria-label="Rule set JSON" className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card">
          <div className="mb-3 flex flex-wrap items-center gap-1.5">
            <Button kind="primary" disabled={!check.ok || !dirty || busy !== null || changedElsewhere} onClick={() => void save()}>
              {busy === "save" ? "Saving…" : "Save"}
            </Button>
            <Button disabled={!dirty} onClick={() => (setText(base.text), setNotice(null))}>
              Revert
            </Button>
            <Button disabled={!check.ok} onClick={() => check.ok && setText(formatRules(check.value))}>
              Format
            </Button>
            <Button disabled={!check.ok} onClick={() => check.ok && downloadText(rulesFileName(app), formatRules(check.value), "application/json")} title="Save the rules in the editor as a nexus-mobile.rules file">
              Export rules file
            </Button>
            <Button onClick={() => fileRef.current?.click()} title="Load a rules file, or the rules a session export was made with, into the editor">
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
            className="nx-scroll h-[60vh] w-full resize-y rounded-lg border border-line-strong bg-soft p-3 font-mono text-[12px] leading-[1.5] text-ink"
          />
          {!check.ok && (
            <ul role="alert" className="mt-1 flex flex-col gap-0.5 text-[12px] text-error">
              {check.issues.map((i, k) => (
                <li key={k} className="font-mono break-all">
                  {i}
                </li>
              ))}
            </ul>
          )}
        </section>
        <aside className="min-w-0 self-start rounded-xl border border-line bg-surface p-4 text-[12.5px] shadow-card">
          <h2 className="mb-1 text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">What these rules check</h2>
          {check.ok ? (
            <ul className="flex list-disc flex-col gap-0.5 pl-4 text-ink">
              {ruleSummary(check.value).map((l, i) => (
                <li key={i} className="break-words">
                  {l}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">Fix the errors to see the summary.</p>
          )}
          <Help />
        </aside>
      </div>
    </>
  );
}

function Help() {
  return (
    <div className="mt-4 flex flex-col gap-2 text-sub">
      <h2 className="text-[10.5px] font-bold tracking-[1.1px] text-muted uppercase">What each check can and cannot conclude</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className="text-ink">{QA_CHECK_LABELS.required}</dt>
        <dd>Fails when the event was logged without the parameter (name or short name).</dd>
        <dt className="text-ink">{QA_CHECK_LABELS.type}</dt>
        <dd>
          Only when an upload batch dump stated the type. Verbose log text carries no types, so on Android captures this is usually <em>not checkable</em>: never a pass, never a fail.
        </dd>
        <dt className="text-ink">{QA_CHECK_LABELS.text_format}</dt>
        <dd>What the exact logged text looks like. Android prints the number 3 and the text &quot;3&quot; the same way, so this says nothing about the type.</dd>
        <dt className="text-ink">{QA_CHECK_LABELS.allowed_values}</dt>
        <dd>Exact match on the logged text (case-sensitive unless ignoreCase).</dd>
        <dt className="text-ink">{QA_CHECK_LABELS.event_name}</dt>
        <dd>The whole name must match. SDK events (origin auto) are skipped unless checkAutoEvents.</dd>
        <dt className="text-ink">{QA_CHECK_LABELS.items_structure}</dt>
        <dd>Only on items logged as a typed array. Android verbose logging has not been seen to log nested items, so on today&apos;s captures this is <em>not checkable</em>.</dd>
        <dt className="text-ink">{QA_CHECK_LABELS.duplicate}</dt>
        <dd>A warning, never a failure: same name and identical parameters within the window. An app can log the same event twice on purpose.</dd>
      </dl>
      <p>
        No check flags a parameter for not being in these rules or not being a GA4 recommended parameter. A passing rule describes what the device logged; it does not prove GA4 received or
        accepted the event.
      </p>
    </div>
  );
}
