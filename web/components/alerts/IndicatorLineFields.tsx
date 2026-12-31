"use client";

import { useState } from "react";
import type { IndicatorInfo } from "../../lib/indicatorsApi";
import { lineOptionKey, type IndicatorLineOption, type IndicatorLineRef } from "../../lib/priceAlerts";

/** Each parameter's value as its field shows it. */
const textsOf = (params: Record<string, number>) => Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]));

/**
 * One side of an edited Indicator alert (#180): what crosses (`of`: the price or a line) or what
 * it crosses (`against`: a line or a level), picked from every registered Indicator's lines, with
 * that Indicator's parameters. A different Indicator starts at its defaults (the one it was saved
 * on, at its saved ones); another output of the same one keeps its parameters. A line on an Indicator that isn't listed now (its Plugin is
 * switched off), or read from another line (#209, "SMA 9 (RSI 14)"), stays offered as it was
 * saved, named as the server names it, with its parameters as they were. What is typed in a parameter is kept as typed; the form says what's wrong with it.
 */
export default function IndicatorLineFields<Plain extends "price" | "level">({
  label,
  plain,
  value,
  saved,
  options,
  onChange,
}: {
  /** The field's name: "Line" or "Against". */
  label: string;
  /** The side's choice that isn't a line: the price for `of`, a level for `against`. */
  plain: { value: Plain; label: string };
  value: IndicatorLineRef | Plain;
  /** The line this side was saved on, with the server's name for it, if it was on one. */
  saved: { ref: IndicatorLineRef; name: string | null } | null;
  options: readonly IndicatorLineOption[];
  onChange: (value: IndicatorLineRef | Plain) => void;
}) {
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    typeof value === "object" ? textsOf(value.params) : {}
  );
  const savedUnlisted = saved && !options.some((o) => o.key === lineOptionKey(saved.ref)) ? saved : null;
  const selected = typeof value === "object" ? lineOptionKey(value) : value;
  // A line read from another (#209) is offered as saved, its own Indicator's parameters editable.
  const info: IndicatorInfo | undefined = typeof value === "object" ? options.find((o) => o.info.key === value.indicator)?.info : undefined;

  const pick = (key: string) => {
    if (key === plain.value) return onChange(plain.value);
    if (savedUnlisted && key === lineOptionKey(savedUnlisted.ref)) {
      setTexts(textsOf(savedUnlisted.ref.params));
      return onChange(savedUnlisted.ref);
    }
    const option = options.find((o) => o.key === key);
    if (!option) return;
    const sameIndicator = typeof value === "object" && value.indicator === option.info.key;
    // The Indicator it was saved on comes back with its saved parameters; another starts at its defaults.
    const params = sameIndicator
      ? value.params
      : saved?.ref.indicator === option.info.key
        ? saved.ref.params
        : Object.fromEntries(option.info.parameters.map((p) => [p.key, p.default]));
    if (!sameIndicator) setTexts(textsOf(params));
    // A listed line is on the price: only the saved line is read from another (#209).
    onChange({ indicator: option.info.key, params, output: option.output });
  };

  return (
    <>
      <label className="flex items-center gap-2">
        <span className="w-20 dim">{label}</span>
        <select value={selected} onChange={(e) => pick(e.target.value)}>
          <option value={plain.value}>{plain.label}</option>
          {savedUnlisted && <option value={lineOptionKey(savedUnlisted.ref)}>{savedUnlisted.name ?? savedUnlisted.ref.indicator}</option>}
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {typeof value === "object" &&
        info?.parameters.map((p) => (
          <label key={p.key} className="flex items-center gap-2">
            <span className="w-20 dim pl-2">{p.label}</span>
            <input
              type="number"
              aria-label={`${label} ${p.label}`}
              className="w-20 tabular-nums"
              min={p.min}
              max={p.max}
              step={p.step ?? (p.type === "integer" ? 1 : 0.1)}
              value={texts[p.key] ?? String(value.params[p.key] ?? p.default)}
              onChange={(e) => {
                const text = e.target.value;
                setTexts((t) => ({ ...t, [p.key]: text }));
                onChange({ ...value, params: { ...value.params, [p.key]: text.trim() === "" ? Number.NaN : Number(text) } });
              }}
            />
          </label>
        ))}
    </>
  );
}
