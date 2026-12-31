// The Price Alerts HTTP API (#165): the current User's alerts, the notices of those that fired,
// and a test message to each delivery channel. Behind the X-Api-Key check like every route of a
// User's own data (ADR-0021): no answer holds another User's, and an id names an alert only
// among the current User's.
//
//   GET    /api/alerts?symbol=AAPL  -> { alerts, allHours }: on one symbol (allHours says whether
//                                      it is watched at all hours, as crypto is), or all of them
//   POST   /api/alerts               { alert } -> 201 { alert }
//   PUT    /api/alerts/:id           { alert } -> { alert }, after replacing it (pausing, resuming
//                                      and editing are all this); it starts watching afresh
//   DELETE /api/alerts/:id           -> 204, or 404 when the User has none by that id
//   GET    /api/alerts/notices       -> { notices, unseen }: the latest that fired, newest first
//   POST   /api/alerts/notices/seen  { upTo? } -> 204, marking them seen up to that id, or all
//   POST   /api/alerts/channels/:channel/test  { <its Settings>? } -> { ok, message }
//   POST   /api/alerts/webhook/test  { url, body, symbol?, price?, interval? } -> { ok, message }
//
// An alert may name a webhook (#197, `webhook: { url, body }`), which is POSTed to when it fires.
// Its test sends a sample, as a fire would with the values given (AAPL at 100 on 1D by default),
// tried once; like a channel's, it answers 200 once the body is valid.
//
// An alert may have an expiry (#198, `expiresOn`, a New York date "2027-01-15"): it is checked
// through that day, New York time, and from midnight after it is answered `status: "expired"`
// (an active or paused one; a triggered one stays triggered). Expired is never stored, so it is
// never sent: a PUT of it as active with a new expiry, or none, resumes one. A past expiry is taken as it is, so
// an alert can be made again as it was (undoing a Drawing's delete); asking for a date in the
// future is the app's to do.
//
// What an alert watches is its `conditions` (#199, #200): one to five, joined with AND, each
// `{ condition, price, target? }`, all on the alert's symbol (a condition may say `symbol`, which
// must be the alert's; 400 for more than five, or one on another symbol).
//
// A condition on a line Drawing (#166) names it in `target`; the Drawing must be one of the
// User's lines on the alert's symbol (400 otherwise), and the condition's `price` is set to the
// line's level now. Each such condition is answered with `line`: the Drawing's tool and its level
// now, or null when the Drawing is gone.
//
// A condition on an Indicator (#171) names its lines in `target` ({ kind: "indicator", of,
// against }): each a registered Indicator's key, parameters and output (400 otherwise), its
// parameters kept resolved, every one; `price` is the level for one `against` a level, else 0.
// Each such condition is answered with `indicator`: its lines' names (`of` null for the price,
// `against` null for the level) and, while it waits on a switched-off Plugin, why (`paused`),
// else null.
//
// A Watchlist alert (#201) names one of the User's Watchlists (`watchlistId`) instead of a
// `symbol` (400 for both, or neither, or a Watchlist that isn't theirs); its conditions are on
// the price and on Indicators, never a line Drawing, and name no symbol. It is answered with
// `watchlist`: the list's id, name and how many symbols it holds now, or null when it is gone.
// No symbol's list holds it (`?symbol=`), and `allHours` is false: its sessions are its stocks',
// and any crypto on the list is watched at all hours. A notice of its fire names the symbol
// that fired.
//
// An alert that isn't the shape (priceAlerts/alerts.ts) answers 400, and one more than
// ALERTS_PER_USER 409; neither changes what is stored. A channel's test sends one message with
// the values in the body, as Test connection does: a string is an unsaved value, null none, and a
// Setting left out is the saved one, so the browser can test a token it can never read. A Setting
// set by environment always uses the env value. It always answers 200 once the body is valid:
// a failed send is an answer, not an error.
import { Router, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { resolveSetting, type SettingName } from "../config.js";
import type { Drawing } from "../drawings.js";
import {
  ALERT_BAR_INTERVALS,
  alertInputProblem,
  barStartAt,
  conditionProblemOf,
  isAlertSymbol,
  isIndicatorTarget,
  type PriceAlertInput,
} from "../priceAlerts/alerts.js";
import type { Condition } from "../priceAlerts/conditions.js";
import { indicatorAlertNames, indicatorAlertPause, resolveIndicatorTarget } from "../priceAlerts/indicatorAlerts.js";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { alertLineOf, lineAlertPrice, lineLevelAt } from "../priceAlerts/lines.js";
import {
  ALERT_CHANNELS,
  isNtfyTopicUrl,
  isTelegramBotToken,
  isTelegramChatId,
  sendNtfy,
  sendTelegram,
  type AlertChannel,
  type Fetch,
} from "../priceAlerts/delivery.js";
import { ALERTS_PER_USER, type PriceAlert, type PriceAlertStore } from "../priceAlerts/store.js";
import { sendWebhook, webhookProblem, type AlertWebhook, type WebhookDeps } from "../priceAlerts/webhook.js";

export interface PriceAlertRoutesDeps {
  store: PriceAlertStore;
  /** Whether a symbol is watched at all hours (crypto). */
  allHours: (symbol: string) => boolean;
  /** One of a User's Drawings as kept now, or null: what an alert on a line is on. */
  drawing: (userId: number, id: string) => Drawing | null;
  /** One of a User's Watchlists, or null: what a Watchlist alert (#201) is on. */
  watchlist: (userId: number, id: number) => { id: number; name: string; symbols: string[] } | null;
  /** The Indicators an alert on one (#171) may name. */
  indicators: IndicatorRegistry;
  /** For a channel's test message; tests pass a fake. */
  fetch?: Fetch;
  /** For a webhook's test (#197): its fetch and DNS lookup; tests pass fakes. */
  webhook?: Pick<WebhookDeps, "fetch" | "lookup">;
  now?: () => number;
}

const CHANNEL_SETTINGS: Record<AlertChannel, readonly SettingName[]> = {
  ntfy: ["NTFY_TOPIC_URL", "NTFY_ACCESS_TOKEN"],
  telegram: ["TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"],
};

const TEST_MESSAGE = { title: "El Dorado: test alert", message: "This is a test. Your Price Alerts will arrive here." };

/** The values a channel's test uses: the body's, else the saved ones; env always wins. */
function testValues(
  channel: AlertChannel,
  body: unknown,
  userId: number
): { values: Partial<Record<SettingName, string>> } | { error: string } {
  const sent = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const names = CHANNEL_SETTINGS[channel];
  const values: Partial<Record<SettingName, string>> = {};
  for (const [name, raw] of Object.entries(sent)) {
    if (!(names as readonly string[]).includes(name)) return { error: `${name} isn't used to test ${channel}.` };
    if (raw !== null && typeof raw !== "string") return { error: `${name} must be a string, or null.` };
  }
  for (const name of names) {
    const resolved = resolveSetting(name, userId);
    const value = resolved.source === "env" || !(name in sent) ? resolved.value : ((sent[name] as string | null)?.trim() ?? "");
    if (value) values[name] = value;
  }
  return { values };
}

async function testChannel(channel: AlertChannel, values: Partial<Record<SettingName, string>>, fetchFn: Fetch) {
  if (channel === "ntfy") {
    const url = values.NTFY_TOPIC_URL;
    if (!url) return { ok: false, message: "Set the ntfy topic URL first." };
    if (!isNtfyTopicUrl(url)) return { ok: false, message: "The ntfy topic URL isn't an http(s) topic URL." };
    const result = await sendNtfy({ url, token: values.NTFY_ACCESS_TOKEN }, TEST_MESSAGE, fetchFn);
    return result.ok ? { ok: true, message: "Sent a test message to your ntfy topic." } : { ok: false, message: `Couldn't send it: ${result.error}.` };
  }
  const botToken = values.TELEGRAM_BOT_TOKEN;
  const chatId = values.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) return { ok: false, message: "Set both the Telegram bot token and the chat ID first." };
  if (!isTelegramBotToken(botToken)) return { ok: false, message: "The Telegram bot token isn't one @BotFather gives." };
  if (!isTelegramChatId(chatId)) return { ok: false, message: "The Telegram chat ID isn't a chat's number or a channel's @name." };
  const result = await sendTelegram({ botToken, chatId }, TEST_MESSAGE, fetchFn);
  return result.ok ? { ok: true, message: "Sent a test message to your Telegram chat." } : { ok: false, message: `Couldn't send it: ${result.error}.` };
}

/** A webhook's test: a sample fire with the body's values, or AAPL at 100 on 1D. */
async function testWebhook(body: unknown, deps: Pick<WebhookDeps, "fetch" | "lookup">, now: number, allHours: (symbol: string) => boolean) {
  const sent = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const webhook = { url: sent.url, body: sent.body ?? "" };
  const problem = webhookProblem(webhook);
  if (problem) return { error: problem };
  const symbol = isAlertSymbol(sent.symbol) ? sent.symbol : "AAPL";
  const price = typeof sent.price === "number" && Number.isFinite(sent.price) ? sent.price : 100;
  const interval = (ALERT_BAR_INTERVALS as readonly unknown[]).includes(sent.interval) ? (sent.interval as (typeof ALERT_BAR_INTERVALS)[number]) : "1D";
  const result = await sendWebhook(
    webhook as AlertWebhook,
    {
      alertId: "test",
      symbol,
      message: `This is a test of ${symbol}'s alert webhook.`,
      price,
      source: "El Dorado",
      delayed: false,
      interval,
      barTime: barStartAt(interval, now, allHours(symbol)),
      firedAt: now,
      test: true,
    },
    { ...deps, attempts: 1 }
  );
  return result.ok ? { ok: true, message: "Sent a sample to your webhook." } : { ok: false, message: `Couldn't send it: ${result.error}.` };
}

function priceAlertsRouter({ store, allHours, drawing: drawingOf, watchlist: watchlistOf, indicators, fetch: fetchFn = fetch, webhook: webhookDeps = {}, now = Date.now }: PriceAlertRoutesDeps) {
  const router = Router();
  /** A condition as the API answers it: on a line, the line now; on an Indicator, its lines' names. */
  const conditionView = (userId: number, symbol: string) => (condition: Condition) => {
    const { target } = condition;
    if (!target) return condition;
    if (isIndicatorTarget(target)) {
      const names = indicatorAlertNames(indicators, target);
      return { ...condition, indicator: { of: names.subject ?? null, against: names.line ?? null, paused: indicatorAlertPause(indicators, target) } };
    }
    const drawing = alertLineOf(drawingOf(userId, target.drawingId), symbol);
    return { ...condition, line: drawing ? { tool: drawing.tool, level: lineLevelAt(drawing, now()) } : null };
  };
  const view = (userId: number) => (alert: PriceAlert) => {
    const conditions = alert.conditions.map(conditionView(userId, alert.symbol ?? ""));
    if (alert.watchlistId === undefined) return { ...alert, conditions, allHours: allHours(alert.symbol ?? "") };
    const list = watchlistOf(userId, alert.watchlistId);
    const watchlist = list ? { id: list.id, name: list.name, symbols: list.symbols.length } : null;
    return { ...alert, conditions, watchlist, allHours: false };
  };
  /** One condition of the body's alert, its Drawing's level or Indicator's lines resolved. */
  const resolvedCondition = (condition: Condition, symbol: string, userId: number): { condition: Condition } | { error: string } => {
    const { target } = condition;
    if (!target) return { condition };
    if (isIndicatorTarget(target)) {
      const resolved = resolveIndicatorTarget(indicators, target);
      if ("error" in resolved) return { error: resolved.error };
      return { condition: { ...condition, target: resolved.target, price: resolved.target.against === "level" ? condition.price : 0 } };
    }
    // On a line: one of the User's on this symbol, and the condition's price is its level now.
    const drawing = alertLineOf(drawingOf(userId, target.drawingId), symbol);
    if (!drawing) {
      return { error: `There's no such line Drawing on ${symbol}: an alert goes on a trend line, ray, extended line, horizontal line or horizontal ray.` };
    }
    const price = lineAlertPrice(drawing, now());
    if (price === null) return { error: "That line has no price above 0 for an alert." };
    return { condition: { ...condition, price } };
  };
  /** The body's alert, checked, each condition's Drawing level or Indicator lines resolved. */
  const inputOf = (body: unknown, userId: number): { input: PriceAlertInput } | { error: string } => {
    const alert: unknown = (body as { alert?: unknown } | undefined)?.alert;
    const problem = alertInputProblem(alert);
    if (problem) return { error: problem };
    const input = alert as PriceAlertInput;
    if (input.watchlistId !== undefined && input.watchlistId !== null && !watchlistOf(userId, input.watchlistId)) {
      return { error: "There's no such Watchlist of yours." };
    }
    const conditions: Condition[] = [];
    for (const [i, condition] of input.conditions.entries()) {
      // A Watchlist alert's conditions are never on a Drawing (alertInputProblem), so they need no symbol.
      const resolved = resolvedCondition(condition, input.symbol ?? "", userId);
      if ("error" in resolved) return { error: conditionProblemOf(resolved.error, i, input.conditions.length) };
      conditions.push(resolved.condition);
    }
    return { input: { ...input, conditions } };
  };

  router.get("/", (req, res) => {
    const { symbol } = req.query;
    if (symbol !== undefined && typeof symbol !== "string") return res.status(400).json({ error: "Name one symbol." });
    const userId = currentUser(req).id;
    const alerts = store.list(userId, symbol).map(view(userId));
    res.json(symbol === undefined ? { alerts } : { alerts, allHours: allHours(symbol) });
  });

  router.post("/", (req, res) => {
    const userId = currentUser(req).id;
    const parsed = inputOf(req.body, userId);
    if ("error" in parsed) return res.status(400).json({ error: parsed.error });
    const alert = store.create(userId, parsed.input);
    if (!alert) return res.status(409).json({ error: `A User keeps at most ${ALERTS_PER_USER} Price Alerts.` });
    res.status(201).json({ alert: view(userId)(alert) });
  });

  router.get("/notices", (req, res) => {
    const limit = Number(req.query.limit);
    res.json(store.notices(currentUser(req).id, Number.isInteger(limit) && limit > 0 ? limit : undefined));
  });

  router.post("/notices/seen", (req, res) => {
    const upTo: unknown = req.body?.upTo;
    if (upTo !== undefined && !Number.isInteger(upTo)) return res.status(400).json({ error: "upTo is a notice's id." });
    store.markSeen(currentUser(req).id, upTo as number | undefined);
    res.status(204).end();
  });

  router.post("/channels/:channel/test", async (req, res, next) => {
    const channel = req.params.channel;
    if (!(ALERT_CHANNELS as readonly string[]).includes(channel)) {
      return res.status(404).json({ error: `There's no ${channel} channel: there are ${ALERT_CHANNELS.join(" and ")}.` });
    }
    const parsed = testValues(channel as AlertChannel, req.body, currentUser(req).id);
    if ("error" in parsed) return res.status(400).json({ error: parsed.error });
    try {
      res.json(await testChannel(channel as AlertChannel, parsed.values, fetchFn));
    } catch (err) {
      next(err);
    }
  });

  router.post("/webhook/test", async (req, res, next) => {
    try {
      const answer = await testWebhook(req.body, webhookDeps, now(), allHours);
      if ("error" in answer) return res.status(400).json({ error: answer.error });
      res.json(answer);
    } catch (err) {
      next(err);
    }
  });

  router.put("/:id", (req, res) => {
    const userId = currentUser(req).id;
    const parsed = inputOf(req.body, userId);
    if ("error" in parsed) return res.status(400).json({ error: parsed.error });
    const alert = store.update(userId, req.params.id, parsed.input);
    if (!alert) return res.status(404).json({ error: "There's no such Price Alert." });
    res.json({ alert: view(userId)(alert) });
  });

  router.delete("/:id", (req, res) => {
    if (!store.remove(currentUser(req).id, req.params.id)) return res.status(404).json({ error: "There's no such Price Alert." });
    res.status(204).end();
  });

  return router;
}

/** Mounts the Price Alerts API at /api/alerts behind the X-Api-Key check. It reads the API's
 * blanket express.json() body, so it is mounted after it. */
export function mountPriceAlertRoutes(app: Express, deps: PriceAlertRoutesDeps): void {
  app.use("/api/alerts", requireApiKey, priceAlertsRouter(deps));
}
