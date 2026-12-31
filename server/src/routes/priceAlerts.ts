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
// An alert on a line Drawing (#166) names it in `target`; the Drawing must be one of the User's
// lines on the alert's symbol (400 otherwise), and the alert's `price` is set to the line's level
// now. Each such alert is answered with `line`: the Drawing's tool and its level now, or null
// when the Drawing is gone.
//
// An alert on an Indicator (#171) names its lines in `target` ({ kind: "indicator", of, against }):
// each a registered Indicator's key, parameters and output (400 otherwise), its parameters kept
// resolved, every one; `price` is the level for one `against` a level, else 0. Each such alert is
// answered with `indicator`: its lines' names (`of` null for the price, `against` null for the
// level) and, while it waits on a switched-off Plugin, why (`paused`), else null.
//
// An alert holds a condition list (#199), one for now; the API takes and answers that one
// condition's fields (`condition`, `price`, `target`) on the alert itself, as it always has
// (PriceAlertBody), translated here and nowhere else.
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
  alertInputOfBody,
  alertInputProblem,
  barStartAt,
  alertBodyOf,
  isAlertSymbol,
  isIndicatorTarget,
  type PriceAlertBody,
  type PriceAlertInput,
} from "../priceAlerts/alerts.js";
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

function priceAlertsRouter({ store, allHours, drawing: drawingOf, indicators, fetch: fetchFn = fetch, webhook: webhookDeps = {}, now = Date.now }: PriceAlertRoutesDeps) {
  const router = Router();
  const view = (userId: number) => (kept: PriceAlert) => {
    const alert = alertBodyOf(kept);
    const shown = { ...alert, allHours: allHours(alert.symbol) };
    if (!alert.target) return shown;
    if (isIndicatorTarget(alert.target)) {
      const names = indicatorAlertNames(indicators, alert.target);
      const indicator = { of: names.subject ?? null, against: names.line ?? null, paused: indicatorAlertPause(indicators, alert.target) };
      return { ...shown, indicator };
    }
    const drawing = alertLineOf(drawingOf(userId, alert.target.drawingId), alert.symbol);
    const line = drawing ? { tool: drawing.tool, level: lineLevelAt(drawing, now()) } : null;
    return { ...shown, line };
  };
  const inputOf = (body: unknown, userId: number): { input: PriceAlertInput } | { error: string } => {
    const parsed = checkedBodyOf(body, userId);
    return "error" in parsed ? parsed : { input: alertInputOfBody(parsed.input) };
  };
  /** The body's alert, checked, its Drawing's level or Indicator's lines resolved, in the API's shape. */
  const checkedBodyOf = (body: unknown, userId: number): { input: PriceAlertBody } | { error: string } => {
    const alert: unknown = (body as { alert?: unknown } | undefined)?.alert;
    const problem = alertInputProblem(alert);
    if (problem) return { error: problem };
    const input = alert as PriceAlertBody;
    if (!input.target) return { input };
    if (isIndicatorTarget(input.target)) {
      const resolved = resolveIndicatorTarget(indicators, input.target);
      if ("error" in resolved) return { error: resolved.error };
      return { input: { ...input, target: resolved.target, price: resolved.target.against === "level" ? input.price : 0 } };
    }
    // On a line: one of the User's on this symbol, and the alert's price is its level now.
    const drawing = alertLineOf(drawingOf(userId, input.target.drawingId), input.symbol);
    if (!drawing) {
      return { error: `There's no such line Drawing on ${input.symbol}: an alert goes on a trend line, ray, extended line, horizontal line or horizontal ray.` };
    }
    const price = lineAlertPrice(drawing, now());
    if (price === null) return { error: "That line has no price above 0 for an alert." };
    return { input: { ...input, price } };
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
