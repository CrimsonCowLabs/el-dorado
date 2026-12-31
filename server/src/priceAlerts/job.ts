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
//
// A Watchlist alert (#201) is checked on its Watchlist's symbols as the list is at this round,
// each as an alert of its own would be, with its own memory, and fires for each symbol where its
// conditions come to hold; a round checks at most WATCHLIST_SYMBOLS_PER_ROUND of them, going round
// a longer list (watchlistAlerts.ts). Their quotes are asked with every other alert's, once.
//
// An alert on a Spread (#211) asks for each of its symbols' quotes with the rest, and is checked
// against the expression worked out from them (alerts.ts's spreadAlertQuote), only once every one
// has a price. It is watched at all hours only when every symbol is; otherwise by its sessions,
// as a stock's is.
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { Drawing } from "../drawings.js";
import {
  alertMessage,
  barStartAt,
  checkAlert,
  isAlertExpired,
  isIndicatorTarget,
  quoteTimeMs,
  fireSourceLabel,
  spreadAlertQuote,
  type AlertFire,
  type AlertLine,
  type AlertQuote,
  type AlertSession,
  type AlertState,
  type ConditionReading,
  type SymbolAlertState,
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
import { symbolAlertState, watchlistStateAfter, watchlistSymbolsToCheck } from "./watchlistAlerts.js";
import { evaluateSpread, spreadAllHours, spreadOf } from "../spreads.js";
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
  /** One of a User's Watchlists as kept now (#201), or null: what a Watchlist alert watches. */
  watchlist: (userId: number, id: number) => { name: string; symbols: string[] } | null;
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

/** Whether an alert watching `sessions` could fire at `now`: on crypto always, on a stock in a session it watches. */
function mayFireNow(sessions: readonly AlertSession[], now: number, allHours: boolean): boolean {
  if (allHours) return true;
  const { equity } = marketSession(new Date(now));
  return equity !== "closed" && (sessions as readonly string[]).includes(equity);
}

/** A Watchlist alert (#201) as an alert of its own on one of its symbols, with that symbol's memory. */
type OnSymbol = CheckedAlert & { alert: CheckedAlert["alert"] & { symbol: string } };
const onSymbol = (checked: CheckedAlert, symbol: string, state: AlertState): OnSymbol => ({ ...checked, alert: { ...checked.alert, symbol }, state });

function tickerQuoteOf(quote: JobQuote | undefined): AlertQuote | null {
  if (!quote || typeof quote.price !== "number" || !Number.isFinite(quote.price)) return null;
  return { price: quote.price, source: quote.source, time: quoteTimeMs(quote.time) };
}

/** The quote an alert on `symbol` is checked against: a ticker's own, or a Spread's (#211)
 * worked out from each of its symbols' quotes, asked with the rest. */
function alertQuoteOf(symbol: string, quotes: ReadonlyMap<string, JobQuote>): AlertQuote | null {
  const spread = spreadOf(symbol);
  if (!spread) return tickerQuoteOf(quotes.get(symbol));
  return spreadAlertQuote(spread.symbols, (s) => tickerQuoteOf(quotes.get(s)), (valueOf) => evaluateSpread(spread, valueOf));
}

/** The tickers to ask quotes for to check an alert on `symbol`: a Spread's (#211) are its symbols. */
const quotedSymbols = (symbol: string): string[] => spreadOf(symbol)?.symbols ?? [symbol];

/** The line a condition is on, as this check reads it: undefined for one on the alert's own
 * price, null when its Drawing is gone or isn't a line on the alert's symbol. */
function lineOf(deps: PriceAlertJobDeps, checked: OnSymbol, { target }: Condition): AlertLine | null | undefined {
  if (target?.kind !== "drawing") return undefined;
  // A Watchlist alert's conditions are never on a Drawing, which is on one symbol.
  if (checked.alert.watchlistId !== undefined) return null;
  const drawing = alertLineOf(deps.drawing(checked.userId, target.drawingId), checked.alert.symbol);
  if (!drawing) return null;
  return { levelAt: (at) => lineLevelAt(drawing, at), key: lineKey(drawing), name: lineName(drawing.tool) };
}

/** What sending a notice by a User's channels needs: shared by the alerts and the saved screens'
 * run after the close (#203). */
export type NoticeDeliveryDeps = Pick<PriceAlertJobDeps, "channels" | "deliver" | "log"> & { store: Pick<PriceAlertStore, "recordDeliveries"> };

/** Sends a notice to its User's channels, titled `title`, and keeps how each took it. Never throws. */
export async function deliverNotice(
  deps: NoticeDeliveryDeps,
  userId: number,
  notice: Pick<AlertNotice, "id" | "message">,
  title: string,
  logLabel: string
): Promise<void> {
  const log = deps.log ?? console.error;
  try {
    const configs = deps.channels(userId);
    if (!configs.ntfy && !configs.telegram) return;
    const results = await deps.deliver(configs, { title, message: notice.message });
    const deliveries: AlertNotice["deliveries"] = {};
    for (const [channel, result] of Object.entries(results)) {
      if (!result) continue;
      deliveries[channel] = result.ok ? { ok: true } : { ok: false, error: result.error };
      if (!result.ok) log(`[alerts] Couldn't send User ${userId}'s ${logLabel} by ${channel}: ${result.error}`);
    }
    deps.store.recordDeliveries(userId, notice.id, deliveries);
  } catch (err) {
    log(`[alerts] Couldn't send User ${userId}'s ${logLabel}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** POSTs a fire to its alert's webhook and keeps how it went on the notice. Never throws. */
async function deliverWebhook(deps: PriceAlertJobDeps, checked: OnSymbol, notice: AlertNotice, fire: AlertFire): Promise<void> {
  const log = deps.log ?? console.error;
  const { alert, userId } = checked;
  if (!alert.webhook) return;
  try {
    const allHours = spreadAllHours(alert.symbol, deps.allHours);
    const payload: WebhookPayload = {
      alertId: alert.id,
      // A Spread's (#211) is its normalized expression, as {{ticker}} is.
      symbol: alert.symbol,
      message: notice.message,
      price: fire.price,
      source: fireSourceLabel(fire),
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
// should it fail after a round that worked. A Watchlist alert's, once for each symbol.
const loggedFailures = new Map<string, string>();
const failureKey = ({ alert }: OnSymbol) => (alert.watchlistId === undefined ? alert.id : `${alert.id}|${alert.symbol}`);
function logOnce(deps: PriceAlertJobDeps, key: string, line: string): void {
  if (loggedFailures.get(key) === line) return;
  loggedFailures.set(key, line);
  (deps.log ?? console.error)(line);
}

/** What each of an alert's conditions is read against at this check, or null when one can't be
 * read now (its Drawing is gone, its Indicator waits or can't be calculated), so the alert isn't
 * checked this round. */
async function readingsOf(
  deps: PriceAlertJobDeps,
  checked: OnSymbol,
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
        logOnce(deps, failureKey(checked), `[alerts] Couldn't check User ${checked.userId}'s ${alert.symbol} alert on an Indicator: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
      continue;
    }
    const line = lineOf(deps, checked, condition);
    if (line === null) return null;
    readings.push({ kind: "price", line });
  }
  loggedFailures.delete(failureKey(checked));
  return readings;
}

/** A Watchlist alert (#201) due this round: its list as it is now and the symbols it checks. */
type DueList = { checked: CheckedAlert; name: string; listed: string[]; symbols: string[] };

/** Checks every active alert once. Resolves once every fire is recorded and sent. */
export async function checkPriceAlerts(deps: PriceAlertJobDeps): Promise<AlertNotice[]> {
  const now = (deps.now ?? Date.now)();
  const due: OnSymbol[] = [];
  const lists: DueList[] = [];
  for (const checked of deps.store.active()) {
    const { alert } = checked;
    if (isAlertExpired(alert, now)) continue;
    if (alert.watchlistId === undefined) {
      if (alert.symbol !== undefined && mayFireNow(alert.sessions, now, spreadAllHours(alert.symbol, deps.allHours))) due.push(checked as OnSymbol);
      continue;
    }
    // Its Watchlist as it is now: one just deleted takes its alerts with it.
    const list = deps.watchlist(checked.userId, alert.watchlistId);
    if (!list) continue;
    const symbols = watchlistSymbolsToCheck(list.symbols, checked.state, (symbol) => mayFireNow(alert.sessions, now, deps.allHours(symbol)));
    lists.push({ checked, name: list.name, listed: list.symbols, symbols });
  }
  const asked = [...new Set([...due.flatMap((c) => quotedSymbols(c.alert.symbol)), ...lists.flatMap((l) => l.symbols)])];
  if (asked.length === 0) return [];
  const quotes = await deps.quotes(asked);
  const fired: Array<{ userId: number; notice: AlertNotice }> = [];
  // The time is read again after the quotes, which can take a while to come.
  const checkedAt = (deps.now ?? Date.now)();
  const seriesOf = indicatorAlertCalculator(deps.indicators);
  const sendWebhook = (checked: OnSymbol, notice: AlertNotice, fire: AlertFire) => {
    if (!checked.alert.webhook) return;
    deps.settle?.(deliverWebhook(deps, checked, notice, fire));
  };
  for (const checked of due) {
    const { alert } = checked;
    if (isAlertExpired(alert, checkedAt)) continue;
    const quote = alertQuoteOf(alert.symbol, quotes);
    const allHours = spreadAllHours(alert.symbol, deps.allHours);
    const readings = await readingsOf(deps, checked, seriesOf, quote, checkedAt, allHours);
    if (!readings) continue;
    const result = checkAlert(alert, quote, checked.state, checkedAt, allHours, readings);
    if (result.kind === "watch") deps.store.recordWatch(checked, result.state);
    if (result.kind !== "fire") continue;
    const notice = deps.store.recordFire(checked, result.state, result.fire, alertMessage(alert, result.fire));
    if (!notice) continue;
    fired.push({ userId: checked.userId, notice });
    sendWebhook(checked, notice, result.fire);
  }
  for (const list of lists) {
    const { checked } = list;
    if (list.symbols.length === 0 || isAlertExpired(checked.alert, checkedAt)) continue;
    const memory = new Map<string, SymbolAlertState>();
    const fires: Array<{ symbol: string; fire: AlertFire; message: string; on: OnSymbol }> = [];
    for (const symbol of list.symbols) {
      const on = onSymbol(checked, symbol, symbolAlertState(checked.state, symbol));
      const keep = (state: AlertState, done = false) =>
        memory.set(symbol, { lastFiredBar: state.lastFiredBar, conditions: state.conditions, checkedAt, ...(done && { done }) });
      const quote = tickerQuoteOf(quotes.get(symbol));
      const allHours = deps.allHours(symbol);
      const readings = await readingsOf(deps, on, seriesOf, quote, checkedAt, allHours);
      const result = readings ? checkAlert(on.alert, quote, on.state, checkedAt, allHours, readings) : null;
      // Skipped (no price, a session it doesn't watch, a condition that can't be read): only when it was checked.
      if (!result || result.kind === "skip") keep(on.state);
      else if (result.kind === "watch") keep(result.state);
      else {
        // A once alert is done for this symbol (watchlistAlerts.ts).
        keep(result.state, checked.alert.firing === "once");
        fires.push({ symbol, fire: result.fire, message: alertMessage(on.alert, result.fire, list.name), on });
      }
    }
    // A symbol off the list no longer has a failure to remember.
    const listed = new Set(list.listed);
    for (const key of loggedFailures.keys()) {
      if (key.startsWith(`${checked.alert.id}|`) && !listed.has(key.slice(checked.alert.id.length + 1))) loggedFailures.delete(key);
    }
    const notices = deps.store.recordWatchlistRound(checked, watchlistStateAfter(list.listed, checked.state, memory), fires);
    for (const notice of notices) {
      fired.push({ userId: checked.userId, notice });
      const fire = fires.find((f) => f.symbol === notice.symbol);
      if (fire) sendWebhook(fire.on, notice, fire.fire);
    }
  }
  await Promise.all(fired.map(({ userId, notice }) => deliverNotice(deps, userId, notice, `El Dorado: ${notice.symbol} alert`, `${notice.symbol} alert`)));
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
