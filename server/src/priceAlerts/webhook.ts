// A Price Alert's webhook (#197): a URL of the User's own that the server POSTs to when the alert
// fires, with a message body the User writes. Its placeholders are TradingView's
// (`{{ticker}}`, `{{close}}`, `{{time}}`, `{{timenow}}`, `{{interval}}`), so a receiver built for
// TradingView's alerts takes El Dorado's unchanged; any other `{{...}}` is left as written. An
// empty body sends El Dorado's own JSON (defaultWebhookBody). As TradingView does, the body goes
// as application/json when it is JSON and text/plain otherwise.
//
// The URL is user input the server requests, on a self-hosted server whose Users often point it
// at their own LAN (Home Assistant, n8n): so private and loopback addresses are allowed, and only
// link-local ones (169.254.0.0/16, where cloud metadata answers, and fe80::/10) and unspecified
// ones are refused, checked on every address the host resolves to. (fetch looks the host up
// again, so a DNS server that answers differently the second time is not stopped: the check is
// against mistakes and plain metadata URLs, not a hostile DNS server.) Only http(s); redirects are
// never followed; each try has WEBHOOK_TIMEOUT_MS; nothing the receiver answers is kept but its
// status. There is no signing secret: TradingView signs nothing, so receivers built for it check
// a passphrase in the body or the URL, which this keeps working (CONTEXT.md, Price Alert). The URL
// can hold such a secret, so it is never logged.
//
// `fetch`, the DNS lookup and the wait between tries are passed in, so tests make no network calls.
import { lookup as dnsLookup } from "node:dns/promises";
import { parseBarInterval, tradingViewInterval as tradingViewIntervalOf } from "../barIntervals.js";
import { isIP } from "node:net";
import type { DeliveryResult, Fetch } from "./delivery.js";

/** What the User sets for an alert's webhook: where to POST, and the body ("" for El Dorado's JSON). */
export interface AlertWebhook {
  url: string;
  body: string;
}

export const WEBHOOK_URL_MAX_LENGTH = 2000;
export const WEBHOOK_BODY_MAX_LENGTH = 4000;
/** How long one try gets, as each of the User's channels gets (delivery.ts). */
export const WEBHOOK_TIMEOUT_MS = 10_000;
/** How many times a fire's POST is tried before it is recorded as failed. */
export const WEBHOOK_ATTEMPTS = 3;
/** How long to wait before the second try, and the third. */
export const WEBHOOK_RETRY_DELAYS_MS = [2_000, 10_000] as const;

/** The placeholders El Dorado fills, by TradingView's names. */
export const WEBHOOK_PLACEHOLDERS = ["ticker", "close", "time", "timenow", "interval"] as const;
export type WebhookPlaceholder = (typeof WEBHOOK_PLACEHOLDERS)[number];

/** What one fire (or a test) sends: the placeholders' values and El Dorado's own JSON's fields. */
export interface WebhookPayload {
  alertId: string;
  symbol: string;
  message: string;
  /** The price that fired it: `{{close}}`. */
  price: number;
  /** Its Market Data Source, as the message names it, and whether it was delayed. */
  source: string;
  delayed: boolean;
  /** The El Dorado Bar Interval ("5m", "1D"). */
  interval: string;
  /** The start of the bar it fired in, epoch ms: `{{time}}`. */
  barTime: number;
  /** When it fired, epoch ms: `{{timenow}}`. */
  firedAt: number;
  test?: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Why a URL isn't one a webhook can be, or null. */
export function webhookUrlProblem(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "") return "A webhook's URL is an http(s) URL.";
  if (value.length > WEBHOOK_URL_MAX_LENGTH) return `A webhook's URL is up to ${WEBHOOK_URL_MAX_LENGTH} characters.`;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return "A webhook's URL is an http(s) URL.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "A webhook's URL is an http(s) URL.";
  if (url.username || url.password) return "A webhook's URL can't hold a user name or password: put a passphrase in its path, query or message.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && blockedAddress(host)) return "A webhook can't go to a link-local or unspecified address.";
  return null;
}

/** Why a value isn't an alert's webhook ({ url, body }), or null. */
export function webhookProblem(value: unknown): string | null {
  if (!isObject(value)) return "A Price Alert's webhook is { url, body }.";
  const urlProblem = webhookUrlProblem(value.url);
  if (urlProblem) return urlProblem;
  if (typeof value.body !== "string" || value.body.length > WEBHOOK_BODY_MAX_LENGTH) {
    return `A webhook's message is up to ${WEBHOOK_BODY_MAX_LENGTH} characters.`;
  }
  return null;
}

/** A webhook's own fields, its URL trimmed. */
export const webhookOf = (webhook: AlertWebhook): AlertWebhook => ({ url: webhook.url.trim(), body: webhook.body });

/** Whether an address is one a webhook never goes to: link-local (cloud metadata) or unspecified. */
export function blockedAddress(address: string): boolean {
  let ip = address.toLowerCase().replace(/^\[|\]$/g, "");
  // An IPv4-mapped IPv6 address is the IPv4 one, written either way: ::ffff:169.254.169.254, or
  // ::ffff:a9fe:a9fe as a URL writes it.
  const mapped = /^(?:0{0,4}:){0,5}:?ffff:(.+)$/.exec(ip)?.[1] ?? (ip.startsWith("::ffff:") ? ip.slice(7) : null);
  if (mapped !== null) {
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    ip = hex ? [parseInt(hex[1], 16) >> 8, parseInt(hex[1], 16) & 255, parseInt(hex[2], 16) >> 8, parseInt(hex[2], 16) & 255].join(".") : mapped;
  }
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || (a === 169 && b === 254);
  }
  if (isIP(ip) === 6) return ip === "::" || /^fe[89ab]/.test(ip);
  return false;
}

/** TradingView's `{{interval}}` for a Bar Interval: minutes as a number, else "1D", "1W", "1M"
 * (a custom one's too, #207: "3", "120", "2D", "3W"). */
export function tradingViewInterval(interval: string): string {
  const spec = parseBarInterval(interval);
  return spec ? tradingViewIntervalOf(spec) : interval;
}

/** A time as TradingView's `{{time}}` writes it: UTC to the second, "2019-08-27T09:56:00Z". */
export const tradingViewTime = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

function placeholderValues(payload: WebhookPayload): Record<WebhookPlaceholder, string> {
  return {
    ticker: payload.symbol,
    close: String(payload.price),
    time: tradingViewTime(payload.barTime),
    timenow: tradingViewTime(payload.firedAt),
    interval: tradingViewInterval(payload.interval),
  };
}

/** The body with TradingView's placeholders filled; one El Dorado can't fill is left as written. */
export function fillPlaceholders(template: string, payload: WebhookPayload): string {
  const values = placeholderValues(payload);
  return template.replace(/\{\{([a-zA-Z_][a-zA-Z0-9_.]*)\}\}/g, (whole, name: string) =>
    (WEBHOOK_PLACEHOLDERS as readonly string[]).includes(name) ? values[name as WebhookPlaceholder] : whole
  );
}

/** El Dorado's own JSON, the body when the User writes none. */
export function defaultWebhookBody(payload: WebhookPayload): string {
  const values = placeholderValues(payload);
  return JSON.stringify({
    source: "el-dorado",
    alertId: payload.alertId,
    ticker: payload.symbol,
    message: payload.message,
    close: payload.price,
    priceSource: payload.source,
    delayed: payload.delayed,
    interval: values.interval,
    time: values.time,
    timenow: values.timenow,
    ...(payload.test ? { test: true } : {}),
  });
}

/** The body a webhook sends for a payload, and its content type. */
export function webhookRequestBody(webhook: AlertWebhook, payload: WebhookPayload): { body: string; contentType: string } {
  const body = webhook.body.trim() === "" ? defaultWebhookBody(payload) : fillPlaceholders(webhook.body, payload);
  let json = false;
  try {
    JSON.parse(body);
    json = true;
  } catch {
    // Not JSON: sent as text, as TradingView sends it.
  }
  return { body, contentType: json ? "application/json" : "text/plain; charset=utf-8" };
}

export type Lookup = (hostname: string) => Promise<string[]>;
const systemLookup: Lookup = async (hostname) => (await dnsLookup(hostname, { all: true })).map((a) => a.address);

export interface WebhookDeps {
  fetch?: Fetch;
  lookup?: Lookup;
  sleep?: (ms: number) => Promise<void>;
  /** How many tries; WEBHOOK_ATTEMPTS by default, 1 for a test. */
  attempts?: number;
}

type Attempt = { result: DeliveryResult; retry: boolean };

/** Why a failed request failed, never naming its URL. */
function failureReason(err: unknown): string {
  if (err instanceof Error && err.name === "TimeoutError") return "no answer in time";
  const cause = err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined;
  if (cause && typeof cause.code === "string") return `couldn't connect (${cause.code})`;
  return err instanceof Error ? err.message : String(err);
}

async function tryOnce(url: string, body: string, contentType: string, deps: Required<Pick<WebhookDeps, "fetch" | "lookup">>): Promise<Attempt> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host)) {
    let addresses: string[];
    try {
      addresses = await deps.lookup(host);
    } catch {
      return { result: { ok: false, error: `couldn't find ${host}` }, retry: true };
    }
    if (addresses.some(blockedAddress)) return { result: { ok: false, error: `${host} is a link-local or unspecified address, which webhooks don't go to` }, retry: false };
  }
  try {
    const res = await deps.fetch(url, {
      method: "POST",
      headers: { "Content-Type": contentType, "User-Agent": "El-Dorado-Alerts" },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
    // Nothing the receiver answers is read but its status.
    void res.body?.cancel().catch(() => {});
    if (res.ok) return { result: { ok: true }, retry: false };
    if (res.status >= 300 && res.status < 400) return { result: { ok: false, error: `the webhook answered a redirect (${res.status}), which isn't followed` }, retry: false };
    return { result: { ok: false, error: `the webhook answered ${res.status}` }, retry: res.status === 429 || res.status >= 500 };
  } catch (err) {
    return { result: { ok: false, error: failureReason(err) }, retry: true };
  }
}

/**
 * POSTs a fire's body to a webhook, trying again after a failure that may pass (no connection,
 * no answer in time, a 429 or 5xx) up to `attempts` times in all. Never throws.
 */
export async function sendWebhook(webhook: AlertWebhook, payload: WebhookPayload, deps: WebhookDeps = {}): Promise<DeliveryResult> {
  const fetchFn = deps.fetch ?? fetch;
  const lookup = deps.lookup ?? systemLookup;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const attempts = Math.max(1, deps.attempts ?? WEBHOOK_ATTEMPTS);
  const problem = webhookUrlProblem(webhook.url);
  if (problem) return { ok: false, error: problem };
  const { body, contentType } = webhookRequestBody(webhook, payload);
  let last: Attempt = { result: { ok: false, error: "not sent" }, retry: false };
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(WEBHOOK_RETRY_DELAYS_MS[Math.min(i - 1, WEBHOOK_RETRY_DELAYS_MS.length - 1)]);
    last = await tryOnce(webhook.url.trim(), body, contentType, { fetch: fetchFn, lookup });
    if (last.result.ok || !last.retry) return last.result;
  }
  if (last.result.ok || attempts === 1) return last.result;
  return { ok: false, error: `${last.result.error} (tried ${attempts} times)` };
}
