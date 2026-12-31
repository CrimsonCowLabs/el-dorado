"use client";

import { Fragment, useRef, useState } from "react";
import {
  ALERT_CONDITION_LABELS,
  ALERT_CONDITIONS,
  addConditionProblem,
  describeLine,
  newIndicatorCondition,
  sameLine,
  sameSide,
  type AlertCondition,
  type AlertConditionInput,
  type AlertConditionView,
  type IndicatorLineChoice,
  type IndicatorLineOption,
  type IndicatorLineRef,
  type IndicatorTarget,
} from "../../lib/priceAlerts";
import IndicatorLineFields from "./IndicatorLineFields";

// A condition list's fields (#199, #200), shared by the Price Alert form and the Screener (#202):
// up to five conditions joined with AND, each added (+ Price condition, + Indicator condition)
// and removed here, in the one condition model both use.

/** What the server answered about a condition as it was saved: its line now, its Indicator's names. */
export type ConditionViewInfo = Pick<AlertConditionView, "line" | "indicator">;

/** One condition in a form: what it is now, the text typed for its price or level, and what it
 * was when the form opened (`saved`, with the server's `view` of it), if it was there then. */
export type ConditionRow = { key: number; condition: AlertConditionInput; text: string; saved: AlertConditionInput | null; view: ConditionViewInfo };

/** Whether a condition has a price or level to enter: its own, or the level an Indicator's line crosses. */
const entersPrice = (c: AlertConditionInput) => !c.target || (c.target.kind === "indicator" && c.target.against === "level");

/** A row's condition with the price typed in it, where it has one to enter. */
const typed = (row: ConditionRow): AlertConditionInput =>
  entersPrice(row.condition) ? { ...row.condition, price: row.text.trim() === "" ? Number.NaN : Number(row.text) } : row.condition;

/** A condition list being edited: its rows, their conditions with what is typed in them, and how
 * to change them. */
export type ConditionRows = {
  rows: ConditionRow[];
  conditions: AlertConditionInput[];
  setRow: (key: number, change: Partial<Pick<ConditionRow, "condition" | "text">>) => void;
  addRow: (condition: AlertConditionInput, text: string) => void;
  removeRow: (key: number) => void;
};

/** The rows of a condition list starting as `initial`, with what the server answered about each (`views`). */
export function useConditionRows(initial: readonly AlertConditionInput[], views?: readonly ConditionViewInfo[]): ConditionRows {
  const nextKey = useRef(initial.length);
  const [rows, setRows] = useState<ConditionRow[]>(() =>
    initial.map((condition, key) => ({ key, condition, text: String(condition.price), saved: condition, view: views?.[key] ?? {} }))
  );
  return {
    rows,
    conditions: rows.map(typed),
    setRow: (key, change) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r))),
    addRow: (condition, text) => {
      const key = nextKey.current++;
      setRows((rs) => [...rs, { key, condition, text, saved: null, view: {} }]);
    },
    removeRow: (key) => setRows((rs) => rs.filter((r) => r.key !== key)),
  };
}

/**
 * A condition list's fields: each condition's (one alone, or each in its own fieldset with a
 * Remove button), then + Price condition and + Indicator condition, while it has fewer than five.
 * An Indicator's lines are picked from the chart's (`chartChoices`) or, when there are none, from
 * every registered Indicator's (`options`, once listed).
 */
export default function ConditionListFields({
  list,
  chartChoices,
  options,
  signed = false,
}: {
  list: ConditionRows;
  chartChoices: readonly IndicatorLineChoice[] | null;
  options: readonly IndicatorLineOption[] | null;
  /** On a Spread (#211), whose value may be 0 or less: a price may be too. */
  signed?: boolean;
}) {
  const { rows, conditions, setRow, addRow, removeRow } = list;
  const cantAdd = addConditionProblem(rows);
  const firstPrice = conditions.find((c) => !c.target && Number.isFinite(c.price))?.price;
  return (
    <>
      {rows.map((row, i) => {
        const fields = (
          <ConditionFields
            row={row}
            first={i === 0}
            chartChoices={chartChoices}
            options={options}
            signed={signed}
            onChange={(change) => setRow(row.key, change)}
          />
        );
        if (rows.length === 1) return <Fragment key={row.key}>{fields}</Fragment>;
        return (
          <fieldset key={row.key} className="flex flex-col gap-2 border-l-2 border-[var(--border)] pl-2" aria-label={`Condition ${i + 1}`}>
            <legend className="flex items-center gap-2 dim">
              {i === 0 ? `Condition ${i + 1}` : `And condition ${i + 1}`}
              <button
                type="button"
                className="term-btn"
                aria-label={`Remove condition ${i + 1}`}
                onClick={() => removeRow(row.key)}
              >
                Remove
              </button>
            </legend>
            {fields}
          </fieldset>
        );
      })}
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="term-btn"
          disabled={!!cantAdd}
          title={cantAdd ?? "Another condition on the price, which must hold too"}
          onClick={() => addRow({ condition: "greater-than", price: firstPrice ?? Number.NaN }, firstPrice === undefined ? "" : String(firstPrice))}
        >
          + Price condition
        </button>
        <button
          type="button"
          className="term-btn"
          disabled={!!cantAdd}
          title={cantAdd ?? "Another condition on an Indicator, which must hold too"}
          onClick={() => {
            const condition: AlertConditionInput = chartChoices
              ? newIndicatorCondition(chartChoices[0], false)
              : { condition: "crossing", price: 0, target: { kind: "indicator", of: "price", against: "level" } };
            addRow(condition, String(condition.price));
          }}
        >
          + Indicator condition
        </button>
        {cantAdd && <span className="dim">{cantAdd}</span>}
      </div>
    </>
  );
}

/**
 * One condition's fields: its comparison, and what it is on. On the price, its price; on a line
 * Drawing, the line where it is now; on an Indicator, what crosses and what it crosses (from the
 * chart's lines, `chartChoices`, or every registered Indicator's, `options`, once listed), and the
 * level where it crosses one.
 */
function ConditionFields({
  row,
  first,
  chartChoices,
  options,
  signed,
  onChange,
}: {
  row: ConditionRow;
  /** Whether it is the list's first condition, whose price field takes the focus. */
  first: boolean;
  chartChoices: readonly IndicatorLineChoice[] | null;
  options: readonly IndicatorLineOption[] | null;
  signed: boolean;
  onChange: (change: Partial<Pick<ConditionRow, "condition" | "text">>) => void;
}) {
  const { condition: draft, text, saved, view } = row;
  const indicator = view.indicator;
  const onIndicator: IndicatorTarget | null = draft.target?.kind === "indicator" ? draft.target : null;
  const setTarget = (target: IndicatorTarget) => onChange({ condition: { ...draft, target } });
  const choiceKey = (ref: IndicatorLineRef | "price" | "level") =>
    typeof ref === "string" ? ref : (chartChoices?.find((c) => sameLine(c.ref, ref))?.key ?? "");
  const setLine = (side: "of" | "against", key: string) => {
    if (!onIndicator) return;
    const choice = chartChoices?.find((c) => c.key === key);
    const ref = choice ? choice.ref : side === "of" ? "price" : "level";
    const next = { ...onIndicator, [side]: ref } as IndicatorTarget;
    // A level starts at the crossing line's last value.
    const { of } = next;
    const last = next.against === "level" && of !== "price" ? chartChoices?.find((c) => sameLine(c.ref, of))?.last : null;
    onChange({ condition: { ...draft, target: next }, ...(last !== null && last !== undefined && { text: String(Number(last.toPrecision(6))) }) });
  };
  const savedTarget = saved?.target?.kind === "indicator" ? saved.target : null;
  const savedSide = (side: "of" | "against") => {
    const ref = savedTarget?.[side];
    return typeof ref === "object" ? { ref, name: indicator?.[side] ?? null } : null;
  };
  // Why it waits is about the lines it was saved on.
  const linesAsSaved =
    !!onIndicator && !!savedTarget && sameSide(onIndicator.of, savedTarget.of) && sameSide(onIndicator.against, savedTarget.against);

  return (
    <>
      <label className="flex items-center gap-2">
        <span className="w-20 dim">Condition</span>
        <select value={draft.condition} onChange={(e) => onChange({ condition: { ...draft, condition: e.target.value as AlertCondition } })}>
          {ALERT_CONDITIONS.map((c) => (
            <option key={c} value={c}>
              {ALERT_CONDITION_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      {onIndicator ? (
        <>
          {chartChoices ? (
            <>
              <label className="flex items-center gap-2">
                <span className="w-20 dim">Line</span>
                <select value={choiceKey(onIndicator.of)} onChange={(e) => setLine("of", e.target.value)}>
                  <option value="price">Price</option>
                  {chartChoices.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2">
                <span className="w-20 dim">Against</span>
                <select value={choiceKey(onIndicator.against)} onChange={(e) => setLine("against", e.target.value)}>
                  <option value="level">A level</option>
                  {chartChoices.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : options ? (
            <>
              <IndicatorLineFields
                label="Line"
                plain={{ value: "price", label: "Price" }}
                value={onIndicator.of}
                saved={savedSide("of")}
                options={options}
                onChange={(of) => setTarget({ ...onIndicator, of })}
              />
              <IndicatorLineFields
                label="Against"
                plain={{ value: "level", label: "A level" }}
                value={onIndicator.against}
                saved={savedSide("against")}
                options={options}
                onChange={(against) => setTarget({ ...onIndicator, against })}
              />
            </>
          ) : (
            <div className="flex items-center gap-2">
              <span className="w-20 dim">Lines</span>
              <span aria-label="Lines">
                {indicator?.of ?? "Price"} against {onIndicator.against === "level" ? "a level" : (indicator?.against ?? "a line")}
              </span>
            </div>
          )}
          {onIndicator.against === "level" && (
            <label className="flex items-center gap-2">
              <span className="w-20 dim">Level</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                className="w-28 tabular-nums"
                value={text}
                onChange={(e) => onChange({ text: e.target.value })}
              />
            </label>
          )}
          {indicator?.paused && linesAsSaved && <p className="amber">{indicator.paused}</p>}
        </>
      ) : draft.target ? (
        <div className="flex items-center gap-2">
          <span className="w-20 dim">Line</span>
          <span className="tabular-nums" aria-label="Line">
            {describeLine(view.line ?? null)}
          </span>
        </div>
      ) : (
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Price</span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min={signed ? undefined : "0"}
            className="w-28 tabular-nums"
            value={text}
            autoFocus={first || saved === null}
            onChange={(e) => onChange({ text: e.target.value })}
          />
        </label>
      )}
    </>
  );
}
