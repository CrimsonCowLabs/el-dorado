// The Price Alert checks (#165): every few seconds, every User's active alerts are checked
// against live quotes, asked through the Market Data Source order like any other quote, so an
// alert fires with no browser open. What fires is kept as a notice the app shows on the next
// visit, and sent to each channel the alert's User has set up.
//
// Only the symbols with an alert that could fire now are asked for: a stock's only while one of
// its alerts watches the Market Session now, crypto's at all hours.
//
// An alert on a line Drawing (#166) reads the Drawing as it is kept now, at every check, so
// moving it moves what is checked. One whose Drawing is gone, or isn't a line on its symbol any
// more, is skipped: deleting a Drawing deletes its alerts or turns them into price alerts, and
// moving one with alerts to another symbol (#181) or making it a tool that isn't a line (#182) is
// refused (routes/drawings.ts), so that is only ever a passing race.
//
// An alert on an Indicator (#171) is checked on the Price Bars of its Bar Interval, calculated as
// the chart calculates them (indicatorAlerts.ts), each history and Indicator once a round however
// many alerts read it. One on a switched-off Plugin's Indicator waits, and is checked again once
// the Plugin is back on.
//
// An alert with a webhook (#197) is POSTed to it as well, apart from the User's channels: its
// tries (webhook.ts) run past the round, so a receiver that is down never holds up the checks or
// the other channels, and how it went is recorded on the notice when they are done.
//
// An alert's conditions (#199, up to five joined with AND, #200) are each read as above, every
// Indicator on the alert's one Bar Interval, and it is checked only when every one can be: one
// whose Drawing is gone or whose Indicator waits holds the whole alert.
//
// An alert past its expiry (#198) isn't checked: by the job's own clock, at the round's start and
// again once the quotes are in, so a round that runs over midnight New York time never fires one.
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { Drawing } from "../drawings.js";
import {
  alertMessage,
  barStartAt,
  checkAlert,
  isAlertExpired,
  isIndicatorTarget,
  quoteTimeMs,
  sourceLabel,
  type AlertFire,
  type AlertLine,
  type AlertQuote,
  type ConditionReading,
} from "./alerts.js";
import type { Condition } from "./conditions.js";
import {
  indicatorAlertCalculator,
  indicatorAlertNames,
  indicatorAlertPause,
  type IndicatorAlertDeps,
} from "./indicatorAlerts.js";
import { alertLineOf, lineKey, lineLevelAt, lineName } from "./lines.js";
import type { ChannelConfigs, deliver as deliverFn } from "./delivery.js";
import type { AlertNotice, CheckedAlert, PriceAlertStore } from "./store.js";
import type { AlertWebhook, WebhookPayload, sendWebhook as sendWebhookFn } from "./webhook.js";

/** How often the alerts are checked. A quote is cached for about a second, so every alert on a
 * symbol is checked against one fetch. */
export const ALERT_CHECK_MS = 10_000;

/** One quote the job reads, as getQuotesBySymbol answers (providers/yahoo.ts's Quote). */
export interface JobQuote {
  price: number | null;
  source: string;
  time: number | null;
}

export interface PriceAlertJobDeps {
  store: PriceAlertStore;
  /** One of a User's Drawings as kept now, or null. */
  drawing: (userId: number, id: string) => Drawing | null;
  /** Live quotes by symbol, through the Market Data Source order, with no last-known ones. */
  quotes: (symbols: string[]) => Promise<Map<string, JobQuote>>;
  /** Whether a symbol is watched at all hours (crypto). */
  allHours: (symbol: string) => boolean;
  /** The channels a User has set up. */
  channels: (userId: number) => ChannelConfigs;
  deliver: (configs: ChannelConfigs, delivery: { title: string; message: string }) => ReturnType<typeof deliverFn>;
  /** POSTs a fire to an alert's webhook (#197), trying again a few times. */
  sendWebhook: (webhook: AlertWebhook, payload: WebhookPayload) => ReturnType<typeof sendWebhookFn>;
  /** Given each webhook delivery as it starts, which may outlast the round; tests await them. */
  settle?: (delivery: Promise<void>) => void;
  /** The Indicator registry and the bars its calculations read, for alerts on an Indicator (#171). */
  indicators: IndicatorAlertDeps;
  now?: () => number;
  log?: (line: string) => void;
}

/** Whether an alert could fire at `now`: crypto's always, a stock's in a session it watches. */
function mayFireNow(checked: CheckedAlert, now: number, allHours: boolean): boolean {
  if (allHours) return true;
  const { equity } = marketSession(new Date(now));
  return equity !== "closed" && (checked.alert.sessions as string[]).includes(equity);
}

function alertQuoteOf(quote: JobQuote | undefined): AlertQuote | null {
  if (!quote || typeof quote.price !== "number" || !Number.isFinite(quote.price)) return null;
  return { price: quote.price, source: quote.source, time: quoteTimeMs(quote.time) };
}

/** The line a condition is on, as this check reads it: undefined for one on the alert's own
 * price, null when its Drawing is gone or isn't a line on the alert's symbol. */
function lineOf(deps: PriceAlertJobDeps, checked: CheckedAlert, { target }: Condition): AlertLine | null | undefined {
  if (target?.kind !== "drawing") return undefined;
  const drawing = alertLineOf(deps.drawing(checked.userId, target.drawingId), checked.alert.symbol);
  if (!drawing) return null;
  return { levelAt: (at) => lineLevelAt(drawing, at), key: lineKey(drawing), name: lineName(drawing.tool) };
}

/** Sends a notice to its User's channels and keeps how each took it. Never throws. */
async function deliverNotice(deps: PriceAlertJobDeps, userId: number, notice: AlertNotice): Promise<void> {
  const log = deps.log ?? console.error;
  try {
    const configs = deps.channels(userId);
    if (!configs.ntfy && !configs.telegram) return;
    const results = await deps.deliver(configs, { title: `El Dorado: ${notice.symbol} alert`, message: notice.message });
    const deliveries: AlertNotice["deliveries"] = {};
    for (const [channel, result] of Object.entries(results)) {
      if (!result) continue;
      deliveries[channel] = result.ok ? { ok: true } : { ok: false, error: result.error };
      if (!result.ok) log(`[alerts] Couldn't send User ${userId}'s ${notice.symbol} alert by ${channel}: ${result.error}`);
    }
    deps.store.recordDeliveries(userId, notice.id, deliveries);
  } catch (err) {
    log(`[alerts] Couldn't send User ${userId}'s ${notice.symbol} alert: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** POSTs a fire to its alert's webhook and keeps how it went on the notice. Never throws. */
async function deliverWebhook(deps: PriceAlertJobDeps, checked: CheckedAlert, notice: AlertNotice, fire: AlertFire): Promise<void> {
  const log = deps.log ?? console.error;
  const { alert, userId } = checked;
  if (!alert.webhook) return;
  try {
    const allHours = deps.allHours(alert.symbol);
    const payload: WebhookPayload = {
      alertId: alert.id,
      symbol: alert.symbol,
      message: notice.message,
      price: fire.price,
      source: sourceLabel(fire.source),
      delayed: fire.delayed,
      interval: alert.interval,
      barTime: fire.barTime !== undefined ? fire.barTime * 1000 : barStartAt(alert.interval, fire.at, allHours),
      firedAt: fire.at,
    };
    const result = await deps.sendWebhook(alert.webhook, payload);
    // The URL may hold a passphrase, so it is never logged.
    if (!result.ok) log(`[alerts] Couldn't send User ${userId}'s ${alert.symbol} alert by webhook: ${result.error}`);
    deps.store.recordDeliveries(userId, notice.id, { webhook: result.ok ? { ok: true } : { ok: false, error: result.error } });
  } catch (err) {
    log(`[alerts] Couldn't send User ${userId}'s ${alert.symbol} alert by webhook: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// The alerts whose Indicator couldn't be calculated, with why, so a lasting failure (a Plugin's
// calculation that throws, bars no source serves) is logged once, not every round, and again
// should it fail after a round that worked.
const loggedFailures = new Map<string, string>();
function logOnce(deps: PriceAlertJobDeps, alertId: string, line: string): void {
  if (loggedFailures.get(alertId) === line) return;
  loggedFailures.set(alertId, line);
  (deps.log ?? console.error)(line);
}

/** What each of an alert's conditions is read against at this check, or null when one can't be
 * read now (its Drawing is gone, its Indicator waits or can't be calculated), so the alert isn't
 * checked this round. */
async function readingsOf(
  deps: PriceAlertJobDeps,
  checked: CheckedAlert,
  seriesOf: ReturnType<typeof indicatorAlertCalculator>,
  quote: AlertQuote | null,
  checkedAt: number,
  allHours: boolean
): Promise<ConditionReading[] | null> {
  const { alert } = checked;
  const readings: ConditionReading[] = [];
  for (const condition of alert.conditions) {
    const { target } = condition;
    if (isIndicatorTarget(target)) {
      if (indicatorAlertPause(deps.indicators.registry, target) !== null) return null;
      try {
        const series = await seriesOf({ ...alert, target }, quote, checkedAt, allHours);
        readings.push({ kind: "indicator", series, names: indicatorAlertNames(deps.indicators.registry, target) });
      } catch (err) {
        logOnce(deps, alert.id, `[alerts] Couldn't check User ${checked.userId}'s ${alert.symbol} alert on an Indicator: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
      continue;
    }
    const line = lineOf(deps, checked, condition);
    if (line === null) return null;
    readings.push({ kind: "price", line });
  }
  loggedFailures.delete(alert.id);
  return readings;
}

/** Checks every active alert once. Resolves once every fire is recorded and sent. */
export async function checkPriceAlerts(deps: PriceAlertJobDeps): Promise<AlertNotice[]> {
  const now = (deps.now ?? Date.now)();
  const due = deps.store.active().filter((c) => !isAlertExpired(c.alert, now) && mayFireNow(c, now, deps.allHours(c.alert.symbol)));
  if (due.length === 0) return [];
  const quotes = await deps.quotes([...new Set(due.map((c) => c.alert.symbol))]);
  const fired: Array<{ userId: number; notice: AlertNotice }> = [];
  // The time is read again after the quotes, which can take a while to come.
  const checkedAt = (deps.now ?? Date.now)();
  const seriesOf = indicatorAlertCalculator(deps.indicators);
  for (const checked of due) {
    const { alert } = checked;
    if (isAlertExpired(alert, checkedAt)) continue;
    const quote = alertQuoteOf(quotes.get(alert.symbol));
    const allHours = deps.allHours(alert.symbol);
    const readings = await readingsOf(deps, checked, seriesOf, quote, checkedAt, allHours);
    if (!readings) continue;
    const result = checkAlert(alert, quote, checked.state, checkedAt, allHours, readings);
    if (result.kind === "watch") deps.store.recordWatch(checked, result.state);
    if (result.kind !== "fire") continue;
    const notice = deps.store.recordFire(checked, result.state, result.fire, alertMessage(alert, result.fire));
    if (!notice) continue;
    fired.push({ userId: checked.userId, notice });
    if (alert.webhook) {
      const sent = deliverWebhook(deps, checked, notice, result.fire);
      deps.settle?.(sent);
    }
  }
  await Promise.all(fired.map(({ userId, notice }) => deliverNotice(deps, userId, notice)));
  return fired.map((f) => f.notice);
}

/** Checks the alerts every ALERT_CHECK_MS, one round at a time, from now until `stop` is called. */
export function startPriceAlertChecks(deps: PriceAlertJobDeps, everyMs = ALERT_CHECK_MS): { stop: () => void } {
  const log = deps.log ?? console.error;
  let running = false;
  const round = () => {
    if (running) return;
    running = true;
    checkPriceAlerts(deps)
      .catch((err) => log(`[alerts] A round of Price Alert checks failed: ${err instanceof Error ? err.message : String(err)}`))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(round, everyMs);
  timer.unref?.();
  round();
  return { stop: () => clearInterval(timer) };
}
