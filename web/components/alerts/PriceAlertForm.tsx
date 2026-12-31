"use client";

import { Fragment, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BAR_INTERVALS, type BarInterval } from "../../lib/chartState";
import { fetchIndicators } from "../../lib/indicatorsApi";
import { fetchWatchlists, WATCHLISTS_QUERY_KEY, WATCHLISTS_STALE_MS } from "../../lib/watchlists";
import {
  ALERT_CONDITION_LABELS,
  ALERT_CONDITIONS,
  ALERT_FIRING_LABELS,
  ALERT_FIRINGS,
  ALERT_NOTE_MAX_LENGTH,
  ALERT_SESSION_LABELS,
  ALERT_SESSIONS,
  DEFAULT_WEBHOOK_BODY_SAMPLE,
  WEBHOOK_BODY_MAX_LENGTH,
  WEBHOOK_PLACEHOLDERS,
  WEBHOOK_URL_MAX_LENGTH,
  addConditionProblem,
  alertDraftProblem,
  alertToday,
  conditionProblemOf,
  describeLine,
  indicatorLineOptions,
  indicatorParamsProblem,
  isIndicatorCondition,
  newIndicatorCondition,
  readsOnBars,
  sameLine,
  sameSide,
  sentInput,
  testAlertWebhook,
  webhookUrlProblem,
  type AlertCondition,
  type AlertConditionInput,
  type AlertConditionView,
  type AlertFiring,
  type IndicatorLineChoice,
  type IndicatorLineOption,
  type IndicatorLineRef,
  type IndicatorTarget,
  type PriceAlertInput,
} from "../../lib/priceAlerts";
import IndicatorLineFields from "./IndicatorLineFields";

/** What the server answered about a condition as it was saved: its line now, its Indicator's names. */
export type ConditionViewInfo = Pick<AlertConditionView, "line" | "indicator">;

/** One condition in the form: what it is now, the text typed for its price or level, and what it
 * was when the form opened (`saved`, with the server's `view` of it), if it was there then. */
type Row = { key: number; condition: AlertConditionInput; text: string; saved: AlertConditionInput | null; view: ConditionViewInfo };

/** Whether a condition has a price or level to enter: its own, or the level an Indicator's line crosses. */
const entersPrice = (c: AlertConditionInput) => !c.target || (c.target.kind === "indicator" && c.target.against === "level");

/** A row's condition with the price typed in it, where it has one to enter. */
const typed = (row: Row): AlertConditionInput =>
  entersPrice(row.condition) ? { ...row.condition, price: row.text.trim() === "" ? Number.NaN : Number(row.text) } : row.condition;

/**
 * A Price Alert's settings (#165), to make one or edit one: what it watches, whether it fires once
 * or once per bar (of which Bar Interval), the Market Sessions a stock alert watches (crypto is
 * watched at all hours) and a note for its message. The chart's alerts menu and the Price Alerts
 * widget both show it.
 *
 * What it watches is up to five conditions joined with AND (#200), each added (+ Price condition,
 * + Indicator condition) and removed here: a condition on the price, its comparison and price; on
 * a line Drawing (#166), which has no price to enter: it names its line, and where the line is
 * now (`views`); or on an Indicator (#171), what crosses (the price or a line) and what it crosses
 * (a line or a level). Every one is read on the alert's one Bar Interval, picked here whenever it
 * has more than one condition or one on an Indicator: a crossing counts for the rest of that bar,
 * a level while it holds. Made from the chart, an Indicator's lines are picked from the chart's
 * (`lineChoices`). Edited (#180), or with the chart showing none, from every registered
 * Indicator's lines, with their parameters, checked as the server checks them; until the
 * Indicators are listed, saved ones show as they were saved, named by the server, which also says
 * why one on a switched-off Plugin's Indicator waits.
 *
 * Any alert can name a webhook (#197): a URL the server POSTs to when it fires, and the body it
 * sends, TradingView's placeholders filled, or El Dorado's own JSON when left empty. Its Test
 * sends a sample of this alert, saved or not.
 *
 * Any alert can have an expiry (#198): the last New York day it is checked on, none by default.
 * A new one is from today on; the one it was saved with may stay, so an expired alert can be
 * edited and stay expired, or be given a new date and resumed.
 *
 * A Watchlist alert (#201) names one of the User's Watchlists, picked here, instead of a symbol:
 * its conditions are watched on every symbol on the list, each firing on its own. Its stocks
 * watch the sessions picked here; crypto on the list is watched at all hours.
 */
export default function PriceAlertForm({
  initial,
  views,
  lineChoices,
  allHours,
  saving,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: PriceAlertInput;
  /** What the server answered about each of `initial`'s conditions, in order: on a line, its tool
   * and level now (null when the Drawing is gone); on an Indicator, its lines' names and whether it waits. */
  views?: readonly ConditionViewInfo[];
  /** Made from the chart: the chart's Indicator lines, which a condition on an Indicator is picked from. */
  lineChoices?: readonly IndicatorLineChoice[];
  allHours: boolean;
  saving: boolean;
  /** Why the last save failed, if it did. */
  error: string | null;
  submitLabel: string;
  onSubmit: (input: PriceAlertInput) => void;
  onCancel: () => void;
}) {
  const { conditions: initialConditions, ...initialRest } = initial;
  const [draft, setDraft] = useState<Omit<PriceAlertInput, "conditions">>(initialRest);
  const nextKey = useRef(initialConditions.length);
  const [rows, setRows] = useState<Row[]>(() =>
    initialConditions.map((condition, key) => ({ key, condition, text: String(condition.price), saved: condition, view: views?.[key] ?? {} }))
  );
  const set = (change: Partial<PriceAlertInput>) => setDraft((d) => ({ ...d, ...change }));
  const setRow = (key: number, change: Partial<Pick<Row, "condition" | "text">>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const addRow = (condition: AlertConditionInput, text: string) => {
    const key = nextKey.current++;
    setRows((rs) => [...rs, { key, condition, text, saved: null, view: {} }]);
  };
  const chartChoices = lineChoices && lineChoices.length > 0 ? lineChoices : null;
  // Picked from the registered Indicators (#180) where the chart's lines aren't offered.
  const editsLines = !chartChoices && rows.some((r) => isIndicatorCondition(r.condition));
  const { data: infos } = useQuery({ queryKey: ["indicators"], queryFn: fetchIndicators, enabled: editsLines, staleTime: 30_000 });
  // A Watchlist alert (#201) picks its list from the User's.
  const onList = draft.watchlistId !== undefined;
  const { data: lists } = useQuery({ queryKey: WATCHLISTS_QUERY_KEY, queryFn: fetchWatchlists, enabled: onList, staleTime: WATCHLISTS_STALE_MS });
  const list = onList ? lists?.find((w) => w.id === draft.watchlistId) : undefined;
  const subject = onList ? (list ? `Watchlist ${list.name}` : "a Watchlist") : (draft.symbol ?? "");
  const options = useMemo(() => (infos ? indicatorLineOptions(infos) : null), [infos]);

  const conditions = rows.map(typed);
  const withPrice: PriceAlertInput = { ...draft, conditions };
  const paramsProblem = infos
    ? conditions.flatMap((c, i) => {
        const problem = isIndicatorCondition(c) ? indicatorParamsProblem(c.target, infos) : null;
        return problem ? [conditionProblemOf(problem, i, conditions.length)] : [];
      })[0]
    : undefined;
  const problem = alertDraftProblem(withPrice, allHours, initial.expiresOn) ?? paramsProblem ?? null;
  const onBars = readsOnBars(conditions);
  const cantAdd = addConditionProblem(rows);
  const firstPrice = conditions.find((c) => !c.target && Number.isFinite(c.price))?.price;
  const webhook = draft.webhook ?? { url: "", body: "" };
  const setWebhook = (change: Partial<typeof webhook>) => set({ webhook: { ...webhook, ...change } });
  const webhookTest = useMutation({
    mutationFn: () =>
      testAlertWebhook(
        { url: webhook.url.trim(), body: webhook.body },
        // A Watchlist alert's sample is of the first symbol on its list.
        { symbol: draft.symbol ?? list?.symbols[0] ?? "AAPL", price: firstPrice ?? 0, interval: draft.interval }
      ),
  });
  const canTestWebhook = webhook.url.trim() !== "" && webhookUrlProblem(webhook.url) === null && !webhookTest.isPending;
  const toggleSession = (s: (typeof ALERT_SESSIONS)[number], on: boolean) =>
    set({ sessions: ALERT_SESSIONS.filter((x) => (x === s ? on : draft.sessions.includes(x))) });

  return (
    <form
      className="price-alert-form flex flex-col gap-2 p-2 text-[11px]"
      aria-label={`${submitLabel} for ${subject}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (problem || saving) return;
        onSubmit(sentInput(withPrice, allHours));
      }}
      onKeyDown={(e) => {
        // Keys typed here are the form's, not the chart's (a symbol, Alt+T, Delete).
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      {onList ? (
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Watchlist</span>
          <select aria-label="Watchlist" value={draft.watchlistId} onChange={(e) => set({ watchlistId: Number(e.target.value) })}>
            {!list && <option value={draft.watchlistId}>{lists ? "A Watchlist that's gone" : "Loading…"}</option>}
            {lists?.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name} ({w.symbols.length})
              </option>
            ))}
          </select>
          <span className="dim">Fires for each symbol on it</span>
        </label>
      ) : (
        <div className="font-bold">{draft.symbol}</div>
      )}
      {rows.map((row, i) => {
        const fields = (
          <ConditionFields
            row={row}
            first={i === 0}
            chartChoices={chartChoices}
            options={options}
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
                onClick={() => setRows((rs) => rs.filter((r) => r.key !== row.key))}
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
      {onBars && (
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Bars</span>
          <select aria-label="Bar Interval" value={draft.interval} onChange={(e) => set({ interval: e.target.value as BarInterval })}>
            {BAR_INTERVALS.map((iv) => (
              <option key={iv} value={iv}>
                {iv}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Fires</span>
          <select value={draft.firing} onChange={(e) => set({ firing: e.target.value as AlertFiring })}>
            {ALERT_FIRINGS.map((f) => (
              <option key={f} value={f}>
                {ALERT_FIRING_LABELS[f]}
              </option>
            ))}
          </select>
        </label>
        {draft.firing === "once-per-bar" && !onBars && (
          <select aria-label="Bar Interval" value={draft.interval} onChange={(e) => set({ interval: e.target.value as BarInterval })}>
            {BAR_INTERVALS.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        )}
      </div>
      {allHours ? (
        <p className="dim">{draft.symbol} is crypto, watched at all hours.</p>
      ) : (
        <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <legend className="dim mb-1">{onList ? "Market Sessions its stocks watch (crypto: all hours)" : "Market Sessions it watches"}</legend>
          {ALERT_SESSIONS.map((s) => (
            <label key={s} className="flex items-center gap-1">
              <input type="checkbox" checked={draft.sessions.includes(s)} onChange={(e) => toggleSession(s, e.target.checked)} />
              {ALERT_SESSION_LABELS[s]}
            </label>
          ))}
        </fieldset>
      )}
      <label className="flex items-center gap-2">
        <span className="w-20 dim">Note</span>
        <input
          className="flex-1 min-w-0"
          maxLength={ALERT_NOTE_MAX_LENGTH}
          placeholder="Added to the message (optional)"
          value={draft.note}
          onChange={(e) => set({ note: e.target.value })}
        />
      </label>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-2">
          <span className="w-20 dim">Expires</span>
          <input
            type="date"
            aria-label="Expiry"
            // The date it was saved with may stay though it has passed, so the browser's own check
            // mustn't refuse it.
            min={initial.expiresOn && initial.expiresOn < alertToday() ? undefined : alertToday()}
            value={draft.expiresOn ?? ""}
            onChange={(e) => set({ expiresOn: e.target.value || undefined })}
          />
        </label>
        {draft.expiresOn ? (
          <button type="button" className="term-btn" onClick={() => set({ expiresOn: undefined })}>
            No expiry
          </button>
        ) : (
          <span className="dim">Never (optional)</span>
        )}
      </div>
      {draft.expiresOn && <p className="dim">Checked through the end of that day, New York time.</p>}
      <fieldset className="flex flex-col gap-1">
        <legend className="dim mb-1">Webhook (optional)</legend>
        <label className="flex items-center gap-2">
          <span className="w-20 dim">URL</span>
          <input
            type="url"
            className="flex-1 min-w-0"
            aria-label="Webhook URL"
            maxLength={WEBHOOK_URL_MAX_LENGTH}
            placeholder="https://… POSTed to when it fires"
            value={webhook.url}
            onChange={(e) => {
              webhookTest.reset();
              setWebhook({ url: e.target.value });
            }}
          />
        </label>
        {webhook.url.trim() !== "" && (
          <>
            <label className="flex items-start gap-2">
              <span className="w-20 dim">Message</span>
              <textarea
                className="flex-1 min-w-0 font-mono"
                aria-label="Webhook message"
                rows={3}
                maxLength={WEBHOOK_BODY_MAX_LENGTH}
                placeholder={`Empty sends El Dorado's JSON: ${DEFAULT_WEBHOOK_BODY_SAMPLE}`}
                value={webhook.body}
                onChange={(e) => setWebhook({ body: e.target.value })}
              />
            </label>
            <p className="dim">TradingView&apos;s placeholders are filled: {WEBHOOK_PLACEHOLDERS.join(" ")}. Any other is sent as written.</p>
            <div className="flex items-center gap-2">
              <button type="button" className="term-btn" disabled={!canTestWebhook} onClick={() => webhookTest.mutate()}>
                {webhookTest.isPending ? "Sending…" : "Test"}
              </button>
              {webhookTest.data && (
                <span className={webhookTest.data.ok ? "up" : "down"} role="status">
                  {webhookTest.data.message}
                </span>
              )}
              {webhookTest.error && (
                <span className="down" role="status">
                  {webhookTest.error instanceof Error ? webhookTest.error.message : "Couldn't send it."}
                </span>
              )}
            </div>
          </>
        )}
      </fieldset>
      {(error || (problem && rows.some((r) => r.text !== "" || isIndicatorCondition(r.condition)))) && (
        <p className="down" role="alert">
          {error ?? problem}
        </p>
      )}
      <div className="flex gap-2">
        <button type="submit" className="term-btn amber" disabled={!!problem || saving}>
          {saving ? "Saving…" : submitLabel}
        </button>
        <button type="button" className="term-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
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
  onChange,
}: {
  row: Row;
  /** Whether it is the alert's first condition, whose price field takes the focus. */
  first: boolean;
  chartChoices: readonly IndicatorLineChoice[] | null;
  options: readonly IndicatorLineOption[] | null;
  onChange: (change: Partial<Pick<Row, "condition" | "text">>) => void;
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
            min="0"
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
