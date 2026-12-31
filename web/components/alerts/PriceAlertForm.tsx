"use client";

import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { BAR_INTERVALS, type BarInterval } from "../../lib/chartState";
import { fetchIndicators } from "../../lib/indicatorsApi";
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
  alertDraftProblem,
  alertToday,
  describeLine,
  indicatorLineOptions,
  indicatorParamsProblem,
  sameLine,
  sameSide,
  sentInput,
  testAlertWebhook,
  webhookUrlProblem,
  type AlertCondition,
  type AlertFiring,
  type IndicatorAlertInfo,
  type IndicatorLineChoice,
  type IndicatorLineRef,
  type IndicatorTarget,
  type PriceAlert,
  type PriceAlertInput,
} from "../../lib/priceAlerts";
import IndicatorLineFields from "./IndicatorLineFields";

/**
 * A Price Alert's settings (#165), to make one or edit one: its condition and price, whether it
 * fires once or once per bar (of which Bar Interval), the Market Sessions a stock alert watches
 * (crypto is watched at all hours) and a note for its message. The chart's alerts menu and the
 * Price Alerts widget both show it. An alert on a line Drawing (#166) has no price to enter: it
 * names its line, and where the line is now (`line`).
 *
 * An alert on an Indicator (#171) names what crosses (the price or a line) and what it crosses (a
 * line or a level), on the bars of its Bar Interval. Made from the chart, both are picked from
 * the chart's Indicator lines (`lineChoices`). Edited (#180), they are picked from every
 * registered Indicator's lines, with their parameters, checked as the server checks them; until
 * the Indicators are listed, they show as they were saved, named by the server (`indicator`),
 * which also says why one on a switched-off Plugin's Indicator waits.
 *
 * Any alert can name a webhook (#197): a URL the server POSTs to when it fires, and the body it
 * sends, TradingView's placeholders filled, or El Dorado's own JSON when left empty. Its Test
 * sends a sample of this alert, saved or not.
 *
 * Any alert can have an expiry (#198): the last New York day it is checked on, none by default.
 * A new one is from today on; the one it was saved with may stay, so an expired alert can be
 * edited and stay expired, or be given a new date and resumed.
 */
export default function PriceAlertForm({
  initial,
  line,
  indicator,
  lineChoices,
  allHours,
  saving,
  error,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: PriceAlertInput;
  /** On a line: its tool and level now, or null when the Drawing is gone. */
  line?: PriceAlert["line"];
  /** On an Indicator: its lines' names and whether it waits, as the server answered them. */
  indicator?: IndicatorAlertInfo;
  /** On an Indicator, made from the chart: the chart's Indicator lines to pick from. */
  lineChoices?: readonly IndicatorLineChoice[];
  allHours: boolean;
  saving: boolean;
  /** Why the last save failed, if it did. */
  error: string | null;
  submitLabel: string;
  onSubmit: (input: PriceAlertInput) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [priceText, setPriceText] = useState(String(initial.price));
  const set = (change: Partial<PriceAlertInput>) => setDraft((d) => ({ ...d, ...change }));
  const onIndicator: IndicatorTarget | null = draft.target?.kind === "indicator" ? draft.target : null;
  // A price to enter: the alert's own, or the level an Indicator's line crosses.
  const entersPrice = !draft.target || onIndicator?.against === "level";
  const withPrice = entersPrice ? { ...draft, price: priceText.trim() === "" ? Number.NaN : Number(priceText) } : draft;
  const choiceKey = (ref: IndicatorLineRef | "price" | "level") =>
    typeof ref === "string" ? ref : (lineChoices?.find((c) => sameLine(c.ref, ref))?.key ?? "");
  const setLine = (side: "of" | "against", key: string) => {
    if (!onIndicator) return;
    const choice = lineChoices?.find((c) => c.key === key);
    const ref = choice ? choice.ref : side === "of" ? "price" : "level";
    const next = { ...onIndicator, [side]: ref } as IndicatorTarget;
    // A level starts at the crossing line's last value.
    const { of } = next;
    if (next.against === "level" && of !== "price") {
      const last = lineChoices?.find((c) => sameLine(c.ref, of))?.last;
      if (last !== null && last !== undefined) setPriceText(String(Number(last.toPrecision(6))));
    }
    set({ target: next });
  };
  // Edited, the lines are picked from the registered Indicators (#180).
  const editsLines = onIndicator !== null && !lineChoices;
  const { data: infos } = useQuery({ queryKey: ["indicators"], queryFn: fetchIndicators, enabled: editsLines, staleTime: 30_000 });
  const options = useMemo(() => (infos ? indicatorLineOptions(infos) : null), [infos]);
  const savedTarget = initial.target?.kind === "indicator" ? initial.target : null;
  const savedSide = (side: "of" | "against") => {
    const ref = savedTarget?.[side];
    return typeof ref === "object" ? { ref, name: indicator?.[side] ?? null } : null;
  };
  // Why it waits is about the lines it was saved on.
  const linesAsSaved =
    !!onIndicator && !!savedTarget && sameSide(onIndicator.of, savedTarget.of) && sameSide(onIndicator.against, savedTarget.against);
  const problem = alertDraftProblem(withPrice, allHours, initial.expiresOn) ?? (onIndicator && infos ? indicatorParamsProblem(onIndicator, infos) : null);
  const webhook = draft.webhook ?? { url: "", body: "" };
  const setWebhook = (change: Partial<typeof webhook>) => set({ webhook: { ...webhook, ...change } });
  const webhookTest = useMutation({
    mutationFn: () =>
      testAlertWebhook(
        { url: webhook.url.trim(), body: webhook.body },
        { symbol: draft.symbol, price: Number.isFinite(withPrice.price) ? withPrice.price : 0, interval: draft.interval }
      ),
  });
  const canTestWebhook = webhook.url.trim() !== "" && webhookUrlProblem(webhook.url) === null && !webhookTest.isPending;
  const toggleSession = (s: (typeof ALERT_SESSIONS)[number], on: boolean) =>
    set({ sessions: ALERT_SESSIONS.filter((x) => (x === s ? on : draft.sessions.includes(x))) });

  return (
    <form
      className="price-alert-form flex flex-col gap-2 p-2 text-[11px]"
      aria-label={`${submitLabel} for ${draft.symbol}`}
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
      <div className="font-bold">{draft.symbol}</div>
      <label className="flex items-center gap-2">
        <span className="w-20 dim">Condition</span>
        <select value={draft.condition} onChange={(e) => set({ condition: e.target.value as AlertCondition })}>
          {ALERT_CONDITIONS.map((c) => (
            <option key={c} value={c}>
              {ALERT_CONDITION_LABELS[c]}
            </option>
          ))}
        </select>
      </label>
      {onIndicator ? (
        <>
          {lineChoices ? (
            <>
              <label className="flex items-center gap-2">
                <span className="w-20 dim">Line</span>
                <select value={choiceKey(onIndicator.of)} onChange={(e) => setLine("of", e.target.value)}>
                  <option value="price">Price</option>
                  {lineChoices.map((c) => (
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
                  {lineChoices.map((c) => (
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
                onChange={(of) => set({ target: { ...onIndicator, of } })}
              />
              <IndicatorLineFields
                label="Against"
                plain={{ value: "level", label: "A level" }}
                value={onIndicator.against}
                saved={savedSide("against")}
                options={options}
                onChange={(against) => set({ target: { ...onIndicator, against } })}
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
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
              />
            </label>
          )}
          <label className="flex items-center gap-2">
            <span className="w-20 dim">Bars</span>
            <select aria-label="Bar Interval" value={draft.interval} onChange={(e) => set({ interval: e.target.value as BarInterval })}>
              {BAR_INTERVALS.map((i) => (
                <option key={i} value={i}>
                  {i}
                </option>
              ))}
            </select>
          </label>
          {indicator?.paused && linesAsSaved && <p className="amber">{indicator.paused}</p>}
        </>
      ) : draft.target ? (
        <div className="flex items-center gap-2">
          <span className="w-20 dim">Line</span>
          <span className="tabular-nums" aria-label="Line">
            {describeLine(line ?? null)}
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
            value={priceText}
            autoFocus
            onChange={(e) => setPriceText(e.target.value)}
          />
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
        {draft.firing === "once-per-bar" && !onIndicator && (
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
          <legend className="dim mb-1">Market Sessions it watches</legend>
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
      {(error || (problem && (priceText !== "" || onIndicator))) && (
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
