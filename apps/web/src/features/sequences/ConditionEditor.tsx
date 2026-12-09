/**
 * Milestone 19: one condition of a step in the sequence builder. The check
 * menu shows only the inputs its check uses; the condition's own validation
 * issues show under it.
 */
import { useState } from "react";
import {
  CONDITION_CHECK_LABELS,
  CONDITION_CHECKS,
  NUMBER_OP_SYMBOLS,
  NUMBER_OPS,
  SEQUENCE_LIMITS,
  stepTitle,
  type NumberOp,
  type SequenceCondition,
  type SequenceStep,
} from "@nexus-mobile/event-engine/protocol";
import { IconButton, inputClass } from "../../components/ui.tsx";
import { valuesFromLines, type ConditionEdit } from "./model.ts";

/** The *is one of* box: one value per line. Its text is kept while typing (an empty line is dropped only from the values). */
function OneOfBox({ values, label, onChange }: { values: string[]; label: string; onChange: (values: string[]) => void }) {
  const joined = values.join("\n");
  const [text, setText] = useState(joined);
  const [seen, setSeen] = useState(joined);
  if (seen !== joined) {
    // The values changed: follow a change from elsewhere (a reload), but keep our own text while typing.
    setSeen(joined);
    if (valuesFromLines(text).join("\n") !== joined) setText(joined);
  }
  return (
    <span className="flex flex-col">
      <textarea
        rows={Math.min(6, Math.max(2, values.length + 1))}
        value={text}
        aria-label={label}
        spellCheck={false}
        placeholder={"USD\nEUR"}
        onChange={(e) => {
          setText(e.target.value);
          onChange(valuesFromLines(e.target.value));
        }}
        className={`${inputClass} h-auto w-44 py-1 font-mono`}
      />
      <span className="mt-0.5 text-[11px] text-muted">One value per line; empty lines are dropped.</span>
    </span>
  );
}

export function ConditionEditor({
  condition: c,
  stepIndex: i,
  index: k,
  steps,
  issues,
  paramListId,
  onChange,
  onRemove,
}: {
  condition: SequenceCondition;
  stepIndex: number;
  index: number;
  steps: readonly SequenceStep[];
  /** The issues of this condition, without their place ("pattern: invalid regular expression: …"). */
  issues: string[];
  paramListId: string;
  onChange: (edit: ConditionEdit) => void;
  onRemove: () => void;
}) {
  const name = (what: string) => `Step ${i + 1} condition ${k + 1}: ${what}`;
  const text = (value: string, what: string, set: (v: string) => void, placeholder = "logged text", width = "w-44") => (
    <input
      value={value}
      placeholder={placeholder}
      aria-label={name(what)}
      spellCheck={false}
      maxLength={SEQUENCE_LIMITS.valueChars}
      onChange={(e) => set(e.target.value)}
      className={`${inputClass} ${width} font-mono`}
    />
  );
  const textCheck = c.check === "equals" || c.check === "not_equals" || c.check === "contains" || c.check === "pattern" || c.check === "one_of" || c.check === "same_as_step";
  const anyCase = textCheck && (
    <label className="flex items-center gap-1 pt-1.5 text-sub">
      <input type="checkbox" checked={("ignoreCase" in c && c.ignoreCase) || false} onChange={(e) => onChange({ ignoreCase: e.target.checked })} />
      any case
    </label>
  );
  const inputs =
    c.check === "present" || c.check === "absent" ? null : (
      <div className="mt-1.5 flex flex-wrap items-start gap-2">
        {(c.check === "equals" || c.check === "not_equals" || c.check === "contains") && text(c.value, "value", (v) => onChange({ value: v }))}
        {c.check === "pattern" && (
          <input
            value={c.pattern}
            placeholder="menu_.*"
            aria-label={name("pattern")}
            spellCheck={false}
            maxLength={SEQUENCE_LIMITS.patternChars}
            aria-invalid={issues.some((x) => x.startsWith("pattern:"))}
            onChange={(e) => onChange({ pattern: e.target.value })}
            className={`${inputClass} w-44 font-mono`}
          />
        )}
        {c.check === "one_of" && <OneOfBox values={c.values} label={name("values")} onChange={(values) => onChange({ values })} />}
        {c.check === "number" && (
          <>
            <select value={c.op} aria-label={name("operator")} onChange={(e) => onChange({ op: e.target.value as NumberOp })} className={inputClass}>
              {NUMBER_OPS.map((op) => (
                <option key={op} value={op}>
                  {NUMBER_OP_SYMBOLS[op]}
                </option>
              ))}
            </select>
            {c.op === "between" ? (
              <>
                {text(c.min ?? "", "min", (v) => onChange({ min: v }), "min", "w-24")}
                <span className="pt-1.5 text-sub">and</span>
                {text(c.max ?? "", "max", (v) => onChange({ max: v }), "max", "w-24")}
              </>
            ) : (
              text(c.value ?? "", "value", (v) => onChange({ value: v }), "number")
            )}
          </>
        )}
        {c.check === "same_as_step" && (
          <>
            <select value={c.step} aria-label={name("step")} onChange={(e) => onChange({ step: Number(e.target.value) })} className={`${inputClass} max-w-48`}>
              {steps.map((st, n) =>
                n < i || n + 1 === c.step ? (
                  <option key={n} value={n + 1}>
                    {n + 1} · {stepTitle(st) || "(no name)"}
                  </option>
                ) : null,
              )}
            </select>
            <input
              value={c.stepParameter ?? ""}
              list={paramListId}
              placeholder="same name"
              aria-label={name("step parameter")}
              spellCheck={false}
              onChange={(e) => onChange({ stepParameter: e.target.value })}
              className={`${inputClass} w-36 font-mono`}
            />
          </>
        )}
        {anyCase}
      </div>
    );
  return (
    <div className="mt-2 ml-6 text-[12.5px]">
      <div className="flex items-center gap-2">
        <input
          value={c.parameter}
          list={paramListId}
          placeholder="parameter"
          aria-label={name("parameter")}
          spellCheck={false}
          aria-invalid={c.parameter.trim() === ""}
          onChange={(e) => onChange({ parameter: e.target.value })}
          className={`${inputClass} w-40 min-w-0 font-mono`}
        />
        <select value={c.check} aria-label={name("check")} onChange={(e) => onChange({ check: e.target.value as SequenceCondition["check"] })} className={`${inputClass} min-w-0`}>
          {CONDITION_CHECKS.map((x) => (
            <option key={x} value={x} disabled={x === "same_as_step" && i === 0}>
              {CONDITION_CHECK_LABELS[x]}
            </option>
          ))}
        </select>
        <IconButton icon="close" label={`Remove step ${i + 1} condition ${k + 1}`} className="ml-auto" onClick={onRemove} />
      </div>
      {inputs && <div className="ml-3 border-l border-line pl-2">{inputs}</div>}
      {issues.length > 0 && (
        <ul className="mt-1 text-[11.5px] text-error">
          {issues.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
