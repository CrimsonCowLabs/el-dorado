// A Price Alert's delivery channels besides the app (#165, ADR-0028): ntfy and Telegram, each set
// up by the User as their own Settings (NTFY_TOPIC_URL and NTFY_ACCESS_TOKEN, TELEGRAM_BOT_TOKEN
// and TELEGRAM_CHAT_ID). They run on the User's own server: a message goes straight from it to
// their ntfy server or to Telegram's Bot API. `fetch` is passed in, so tests never call either.
import { getSetting } from "../config.js";

export const ALERT_CHANNELS = ["ntfy", "telegram"] as const;
export type AlertChannel = (typeof ALERT_CHANNELS)[number];

/** How long one channel gets to take a message. */
export const DELIVERY_TIMEOUT_MS = 10_000;

export type Fetch = typeof fetch;

export interface NtfyConfig {
  url: string;
  token?: string;
}
export interface TelegramConfig {
  botToken: string;
  chatId: string;
}
export interface ChannelConfigs {
  ntfy?: NtfyConfig;
  telegram?: TelegramConfig;
}

/** One message to send: a short title and its text. */
export interface AlertDelivery {
  title: string;
  message: string;
}

export type DeliveryResult = { ok: true } | { ok: false; error: string };

export const isNtfyTopicUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.pathname.length > 1;
  } catch {
    return false;
  }
};
export const isTelegramBotToken = (value: string): boolean => /^\d+:[A-Za-z0-9_-]{20,}$/.test(value);
export const isTelegramChatId = (value: string): boolean => /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,31})$/.test(value);

/** The channels the User has set up: ntfy with a topic URL, Telegram with both a bot and a chat. */
export function userChannels(userId: number): ChannelConfigs {
  const configs: ChannelConfigs = {};
  const url = getSetting("NTFY_TOPIC_URL", userId);
  if (url) configs.ntfy = { url, token: getSetting("NTFY_ACCESS_TOKEN", userId) || undefined };
  const botToken = getSetting("TELEGRAM_BOT_TOKEN", userId);
  const chatId = getSetting("TELEGRAM_CHAT_ID", userId);
  if (botToken && chatId) configs.telegram = { botToken, chatId };
  return configs;
}

const failure = (err: unknown): DeliveryResult => ({
  ok: false,
  error: err instanceof Error && err.name === "TimeoutError" ? "no answer in time" : err instanceof Error ? err.message : String(err),
});

/** A header value ntfy can take: HTTP headers are Latin-1, so anything else is dropped. */
const headerSafe = (text: string) => text.replace(/[^\x20-\x7e]/g, "").slice(0, 250);

/** Publishes to an ntfy topic: the message as the body, its title in the Title header. */
export async function sendNtfy(config: NtfyConfig, delivery: AlertDelivery, fetchFn: Fetch = fetch): Promise<DeliveryResult> {
  try {
    const headers: Record<string, string> = { Title: headerSafe(delivery.title), Tags: "chart_with_upwards_trend" };
    if (config.token) headers.Authorization = `Bearer ${config.token}`;
    const res = await fetchFn(config.url, {
      method: "POST",
      headers,
      body: delivery.message,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (res.ok) return { ok: true };
    return { ok: false, error: `ntfy answered ${res.status}${res.status === 401 || res.status === 403 ? ": check the access token" : ""}` };
  } catch (err) {
    return failure(err);
  }
}

/** Sends a Telegram message from the User's bot to their chat, through the Bot API. */
export async function sendTelegram(config: TelegramConfig, delivery: AlertDelivery, fetchFn: Fetch = fetch): Promise<DeliveryResult> {
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${config.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: config.chatId, text: `${delivery.title}\n${delivery.message}`, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    if (res.ok) return { ok: true };
    // The Bot API says why in `description` ("Unauthorized", "Bad Request: chat not found"); the
    // URL, which holds the token, is never part of the error.
    const body = (await res.json().catch(() => null)) as { description?: unknown } | null;
    const why = typeof body?.description === "string" ? body.description : `HTTP ${res.status}`;
    return { ok: false, error: `Telegram answered: ${why}` };
  } catch (err) {
    return failure(err);
  }
}

/** Sends one message to each channel set up, at once, and says how each took it. */
export async function deliver(
  configs: ChannelConfigs,
  delivery: AlertDelivery,
  fetchFn: Fetch = fetch
): Promise<Partial<Record<AlertChannel, DeliveryResult>>> {
  const sends: Array<Promise<[AlertChannel, DeliveryResult]>> = [];
  if (configs.ntfy) sends.push(sendNtfy(configs.ntfy, delivery, fetchFn).then((r) => ["ntfy", r]));
  if (configs.telegram) sends.push(sendTelegram(configs.telegram, delivery, fetchFn).then((r) => ["telegram", r]));
  return Object.fromEntries(await Promise.all(sends));
}
