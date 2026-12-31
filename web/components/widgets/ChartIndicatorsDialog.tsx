"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  fillStyle,
  indicatorLabel,
  outputLabel,
  outputStyle,
  paneOf,
  paramsOf,
  paramsProblem,
  paramValueProblem,
  shownIndicators,
  type ShownIndicator,
} from "../../lib/chartIndicators";
import {
  canReadFrom,
  dependantsOf,
  INDICATOR_WIDTHS,
  MAX_CHART_INDICATORS,
  type ChartIndicator,
  type IndicatorChange,
  type IndicatorWidth,
} from "../../lib/chartState";
import type { IndicatorInfo, IndicatorParameterInfo } from "../../lib/indicatorsApi";
import type { TemplateContent } from "../../lib/indicatorTemplates";
import ChartIndicatorTemplates from "./ChartIndicatorTemplates";

/**
 * The chart's Indicators dialog (#162), under the Indicators button in the top bar: search the
 * registered Indicators (the core's, and each switched-on Plugin's) and add one, as many copies
 * as wanted; then edit each copy's parameters and colours, or remove it, or put a Price Alert on
 * it (#171), which opens the chart's alerts menu with a new alert on its line. A copy's Source
 * (#209) is the price or another copy's output (an SMA of the RSI); removing a copy others read
 * asks first, naming them, and removes them with it, as they can't be calculated without it. Under them, the
 * User's Indicator templates (#208): the chart's Indicators saved by name, and applied to it. A click elsewhere or
 * Escape closes it; Escape then goes no further, so it doesn't also restore a maximized chart.
 */
export default function ChartIndicatorsDialog({
  copies,
  paneSizes,
  infos,
  listError,
  onAdd,
  onChange,
  onRemove,
  onAlert,
  onApplyTemplate,
}: {
  copies: readonly ChartIndicator[];
  /** Each pane's share of the chart's height, which a template saves with its copies. */
  paneSizes: Readonly<Record<string, number>>;
  /** Every Indicator usable now; undefined until the server has listed them. */
  infos: readonly IndicatorInfo[] | undefined;
  /** Why the server couldn't list them, if it couldn't. */
  listError: string | null;
  onAdd: (info: IndicatorInfo) => void;
  onChange: (id: string, change: IndicatorChange) => void;
  onRemove: (id: string) => void;
  /** Starts a new Price Alert on a copy, drawn over the price (`onPrice`) or in its pane. */
  /** Left out where a Price Alert can't be set (a Spread, #210): no Alert button. */
  onAlert?: (id: string, onPrice: boolean) => void;
  /** Puts a template's Indicators (#208) on the chart, as applied to its own. */
  onApplyTemplate: (next: TemplateContent) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  /** The copy whose removal is waiting to be confirmed, as others read it (#209). */
  const [confirming, setConfirming] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    // Capture, so this runs before the Workspace's own Escape (restore) listener.
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const shownById = useMemo(() => new Map(shownIndicators(copies, infos).map((s) => [s.copy.id, s])), [copies, infos]);
  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = infos ?? [];
    if (!q) return all;
    return all.filter((i) => `${i.name} ${i.shortName} ${i.description ?? ""}`.toLowerCase().includes(q));
  }, [infos, query]);
  const full = copies.length >= MAX_CHART_INDICATORS;

  return (
    <div className="chart-menu-root" ref={rootRef}>
      <button
        type="button"
        className={`chart-btn ${open ? "active" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        Indicators{copies.length > 0 ? ` ${copies.length}` : ""}
      </button>
      {open && (
        <div className="chart-menu chart-indicators" role="dialog" aria-label="Indicators">
          <input
            className="chart-indicators-search"
            type="search"
            placeholder="Search Indicators"
            aria-label="Search Indicators"
            value={query}
            autoFocus
            onChange={(e) => setQuery(e.target.value)}
          />
          <ul className="chart-indicators-list" aria-label="Add an Indicator">
            {listError && <li className="chart-indicators-note down">Indicators unavailable: {listError}</li>}
            {!listError && !infos && <li className="chart-indicators-note">Loading…</li>}
            {infos && found.length === 0 && <li className="chart-indicators-note">No Indicator matches.</li>}
            {found.map((info) => (
              <li key={info.key}>
                <button
                  type="button"
                  className="chart-menu-item chart-indicators-add"
                  disabled={full}
                  title={info.description ?? info.name}
                  aria-label={`Add ${info.name}`}
                  onClick={() => onAdd(info)}
                >
                  <span>{info.name}</span>
                  <span className="chart-indicators-tag">{info.placement === "pane" ? "pane" : "on price"}</span>
                </button>
              </li>
            ))}
          </ul>
          {copies.length > 0 && (
            <>
              <div className="chart-indicators-heading">On this chart</div>
              <ul className="chart-indicators-list" aria-label="On this chart">
                {copies.map((copy) => {
                  const shown = shownById.get(copy.id) ?? null;
                  const label = shown ? indicatorLabel(shown) : copy.indicator;
                  const dependants = dependantsOf(copies, copy.id);
                  const nameOf = (c: ChartIndicator) => {
                    const s = shownById.get(c.id);
                    return s ? indicatorLabel(s) : c.indicator;
                  };
                  return (
                    <li key={copy.id} className="chart-indicators-copy">
                      <div className="chart-indicators-row">
                        {shown && (
                          <span className="chart-swatch" style={{ background: outputStyle(copy, shown.info.outputs[0]).color }} />
                        )}
                        <span className={`chart-indicators-label ${shown ? "" : "dim"}`}>
                          {label}
                          {!shown && infos && (copy.source && infos.some((i) => i.key === copy.indicator) ? " (its source isn't available)" : " (not available)")}
                        </span>
                        {shown && (
                          <button
                            type="button"
                            className="chart-btn"
                            aria-expanded={editing === copy.id}
                            aria-label={`Edit ${label}`}
                            onClick={() => setEditing((e) => (e === copy.id ? null : copy.id))}
                          >
                            Edit
                          </button>
                        )}
                        {shown && onAlert && (
                          <button
                            type="button"
                            className="chart-btn"
                            aria-label={`Alert on ${label}`}
                            title={`A Price Alert on ${label}, checked by the server`}
                            onClick={() => {
                              setOpen(false);
                              onAlert(copy.id, paneOf(shown) === "price");
                            }}
                          >
                            Alert
                          </button>
                        )}
                        <button
                          type="button"
                          className="chart-btn"
                          aria-label={`Remove ${label}`}
                          onClick={() => (dependants.length > 0 ? setConfirming(copy.id) : onRemove(copy.id))}
                        >
                          Remove
                        </button>
                      </div>
                      {confirming === copy.id && dependants.length > 0 && (
                        <div className="chart-indicators-confirm" role="alertdialog" aria-label={`Remove ${label}?`}>
                          <span>
                            {dependants.map(nameOf).join(", ")} {dependants.length === 1 ? "is" : "are"} calculated from {label}: removing it
                            removes {dependants.length === 1 ? "that" : "those"} too.
                          </span>
                          <button
                            type="button"
                            className="chart-btn"
                            onClick={() => {
                              setConfirming(null);
                              onRemove(copy.id);
                            }}
                          >
                            Remove {dependants.length + 1}
                          </button>
                          <button type="button" className="chart-btn" onClick={() => setConfirming(null)}>
                            Cancel
                          </button>
                        </div>
                      )}
                      {shown && editing === copy.id && (
                        <CopyEditor
                          shown={shown}
                          label={label}
                          sources={[...shownById.values()].filter((s) => canReadFrom(copies, copy.id, s.copy.id))}
                          onChange={(c) => onChange(copy.id, c)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <ChartIndicatorTemplates chart={{ indicators: [...copies], paneSizes: { ...paneSizes } }} infos={infos} onApply={onApplyTemplate} />
        </div>
      )}
    </div>
  );
}

/** A Source choice's value: the copy's id and its output's key. */
const sourceValue = (copy: string, output: string) => JSON.stringify([copy, output]);

/** One copy's source (#209), parameters, each output's colour and width, and each fill's colours (#163). */
function CopyEditor({
  shown,
  label,
  sources,
  onChange,
}: {
  shown: ShownIndicator;
  label: string;
  /** The other copies it can be calculated from (canReadFrom), each output a choice. */
  sources: readonly ShownIndicator[];
  onChange: (change: IndicatorChange) => void;
}) {
  const params = paramsOf(shown);
  const source = shown.copy.source;
  return (
    <div className="chart-indicators-editor" role="group" aria-label={`${label} settings`}>
      <label className="chart-indicators-field">
        <span>Source</span>
        <select
          className="chart-select"
          aria-label="Source"
          title="What it is calculated from: the price, or another Indicator's line on this chart"
          value={source ? sourceValue(source.copy, source.output) : ""}
          onChange={(e) => {
            if (e.target.value === "") return onChange({ source: null });
            const [copy, output] = JSON.parse(e.target.value) as [string, string];
            onChange({ source: { copy, output } });
          }}
        >
          <option value="">Price</option>
          {sources.flatMap((s) =>
            s.info.outputs.map((o) => (
              <option key={sourceValue(s.copy.id, o.key)} value={sourceValue(s.copy.id, o.key)}>
                {outputLabel(s, o.key)}
              </option>
            ))
          )}
        </select>
      </label>
      {shown.info.parameters.map((p) => (
        <ParamInput
          key={p.key}
          param={p}
          value={params[p.key]}
          problemWith={(v) => paramsProblem(shown.info, { ...params, [p.key]: v })}
          onCommit={(v) => onChange({ params: { [p.key]: v } })}
        />
      ))}
      {shown.info.outputs.map((o) => {
        const style = outputStyle(shown.copy, o);
        return (
          <div key={o.key} className="chart-indicators-field">
            <span>{o.label}</span>
            <input
              type="color"
              aria-label={`${o.label} colour`}
              value={style.color}
              onChange={(e) => onChange({ styles: { [o.key]: { color: e.target.value } } })}
            />
            {o.kind === "histogram" ? (
              <input
                type="color"
                aria-label={`${o.label} colour below zero`}
                value={style.negativeColor}
                onChange={(e) => onChange({ styles: { [o.key]: { negativeColor: e.target.value } } })}
              />
            ) : (
              <select
                className="chart-select"
                aria-label={`${o.label} width`}
                value={style.width}
                onChange={(e) => onChange({ styles: { [o.key]: { width: Number(e.target.value) as IndicatorWidth } } })}
              >
                {INDICATOR_WIDTHS.map((w) => (
                  <option key={w} value={w}>
                    {w}px
                  </option>
                ))}
              </select>
            )}
          </div>
        );
      })}
      {(shown.info.fills ?? []).map((f) => {
        const style = fillStyle(shown.copy, f);
        return (
          <div key={f.key} className="chart-indicators-field">
            <span>{f.label}</span>
            <input
              type="color"
              aria-label={`${f.label} colour`}
              value={style.color}
              onChange={(e) => onChange({ styles: { [f.key]: { color: e.target.value } } })}
            />
            {f.negativeColor !== undefined && (
              <input
                type="color"
                aria-label={`${f.label} colour where it is below`}
                value={style.negativeColor}
                onChange={(e) => onChange({ styles: { [f.key]: { negativeColor: e.target.value } } })}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Whether `value` is one a parameter can take. */
function validParam(p: IndicatorParameterInfo, value: number): boolean {
  return paramValueProblem(p, value) === null;
}

/**
 * A parameter's field: what is typed is kept as typed, and saved once it is a value it can take,
 * within its bounds and with the copy's other parameters (`problemWith`, #174). While it breaks a
 * rule with them, the rule is shown under the field; and once another parameter's change mends it,
 * it is saved, so a field never shows a good value that isn't the copy's.
 */
function ParamInput({
  param,
  value,
  problemWith,
  onCommit,
}: {
  param: IndicatorParameterInfo;
  value: number;
  problemWith: (v: number) => string | null;
  onCommit: (v: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const parsed = Number(draft);
  const inBounds = draft.trim() !== "" && validParam(param, parsed);
  const problem = inBounds ? problemWith(parsed) : null;
  const valid = inBounds && problem === null;
  const hadProblem = useRef(false);
  useEffect(() => {
    if (hadProblem.current && valid && parsed !== value) onCommit(parsed);
    hadProblem.current = problem !== null;
  });
  return (
    <>
      <label className="chart-indicators-field">
        <span>{param.label}</span>
        <input
          type="number"
          className={`chart-indicators-number ${valid ? "" : "invalid"}`}
          aria-invalid={!valid}
          min={param.min}
          max={param.max}
          step={param.step ?? (param.type === "integer" ? 1 : 0.1)}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            const v = Number(e.target.value);
            if (e.target.value.trim() !== "" && validParam(param, v) && v !== value && problemWith(v) === null) onCommit(v);
          }}
        />
      </label>
      {problem && (
        <div className="chart-indicators-problem" role="alert">
          {problem}
        </div>
      )}
    </>
  );
}
