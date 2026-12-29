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
// more, is skipped: deleting a Drawing deletes its alerts or turns them into price alerts
// (routes/drawings.ts), so that is only ever a passing race.
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { Drawing } from "../drawings.js";
import { alertMessage, checkAlert, quoteTimeMs, type AlertLine, type AlertQuote } from "./alerts.js";
import { canCarryAlert, lineKey, lineLevelAt, lineName } from "./lines.js";
import type { ChannelConfigs, deliver as deliverFn } from "./delivery.js";
import type { AlertNotice, CheckedAlert, PriceAlertStore } from "./store.js";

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

/** The line an alert is on, as this check reads it: undefined for an alert on its own price,
 * null when its Drawing is gone or isn't a line on the alert's symbol. */
function lineOf(deps: PriceAlertJobDeps, checked: CheckedAlert): AlertLine | null | undefined {
  const { target, symbol } = checked.alert;
  if (!target) return undefined;
  const drawing = deps.drawing(checked.userId, target.drawingId);
  if (!drawing || drawing.symbol !== symbol || !canCarryAlert(drawing.tool)) return null;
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

/** Checks every active alert once. Resolves once every fire is recorded and sent. */
export async function checkPriceAlerts(deps: PriceAlertJobDeps): Promise<AlertNotice[]> {
  const now = (deps.now ?? Date.now)();
  const due = deps.store.active().filter((c) => mayFireNow(c, now, deps.allHours(c.alert.symbol)));
  if (due.length === 0) return [];
  const quotes = await deps.quotes([...new Set(due.map((c) => c.alert.symbol))]);
  const fired: Array<{ userId: number; notice: AlertNotice }> = [];
  // The time is read again after the quotes, which can take a while to come.
  const checkedAt = (deps.now ?? Date.now)();
  for (const checked of due) {
    const { alert } = checked;
    const line = lineOf(deps, checked);
    if (line === null) continue;
    const result = checkAlert(alert, alertQuoteOf(quotes.get(alert.symbol)), checked.state, checkedAt, deps.allHours(alert.symbol), line);
    if (result.kind === "watch") deps.store.recordWatch(checked, result.state);
    if (result.kind !== "fire") continue;
    const notice = deps.store.recordFire(checked, result.state, result.fire, alertMessage(alert, result.fire));
    if (notice) fired.push({ userId: checked.userId, notice });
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
