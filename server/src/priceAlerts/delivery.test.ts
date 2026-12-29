import { afterEach, describe, expect, it, vi } from "vitest";
import { memorySettingsStore, setSettingsStore, setStoredSetting } from "../config.js";
import { deliver, isNtfyTopicUrl, isTelegramBotToken, isTelegramChatId, sendNtfy, sendTelegram, userChannels, type Fetch } from "./delivery.js";

// ntfy and Telegram (#165), with a fake fetch: no message ever leaves the test.
const delivery = { title: "El Dorado: AAPL alert", message: "AAPL crossed 200.00: 201.00 from Nasdaq, real-time." };
const BOT = "123456:ABCdefGHIjklMNOpqrSTUvwxYZ_0123456";

function fakeFetch(answer: Response | Error = new Response("{}", { status: 200 })) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (answer instanceof Error) throw answer;
    return answer.clone();
  });
  return { fetch: fn as unknown as Fetch, calls };
}

afterEach(() => setSettingsStore(null));

describe("sendNtfy", () => {
  it("publishes the message to the topic, with its title and the access token", async () => {
    const { fetch, calls } = fakeFetch();
    expect(await sendNtfy({ url: "https://ntfy.example/alerts", token: "tk_secret" }, delivery, fetch)).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://ntfy.example/alerts");
    expect(calls[0].init).toMatchObject({
      method: "POST",
      body: delivery.message,
      headers: { Title: delivery.title, Authorization: "Bearer tk_secret" },
    });
  });

  it("says why it failed", async () => {
    expect(await sendNtfy({ url: "https://ntfy.example/a" }, delivery, fakeFetch(new Response("", { status: 403 })).fetch)).toEqual({
      ok: false,
      error: "ntfy answered 403: check the access token",
    });
    expect(await sendNtfy({ url: "https://ntfy.example/a" }, delivery, fakeFetch(new Error("connect ECONNREFUSED")).fetch)).toEqual({
      ok: false,
      error: "connect ECONNREFUSED",
    });
  });
});

describe("sendTelegram", () => {
  it("sends the message from the bot to the chat", async () => {
    const { fetch, calls } = fakeFetch(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    expect(await sendTelegram({ botToken: BOT, chatId: "-1001" }, delivery, fetch)).toEqual({ ok: true });
    expect(calls[0].url).toBe(`https://api.telegram.org/bot${BOT}/sendMessage`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      chat_id: "-1001",
      text: `${delivery.title}\n${delivery.message}`,
      disable_web_page_preview: true,
    });
  });

  it("says why Telegram refused, never with the token", async () => {
    const answer = new Response(JSON.stringify({ ok: false, description: "Bad Request: chat not found" }), { status: 400 });
    const result = await sendTelegram({ botToken: BOT, chatId: "42" }, delivery, fakeFetch(answer).fetch);
    expect(result).toEqual({ ok: false, error: "Telegram answered: Bad Request: chat not found" });
    expect(JSON.stringify(result)).not.toContain(BOT);
  });
});

describe("deliver", () => {
  it("sends to each channel set up, and to none that isn't", async () => {
    const { fetch, calls } = fakeFetch();
    expect(await deliver({}, delivery, fetch)).toEqual({});
    expect(calls).toHaveLength(0);
    const results = await deliver({ ntfy: { url: "https://ntfy.example/a" }, telegram: { botToken: BOT, chatId: "42" } }, delivery, fetch);
    expect(results).toEqual({ ntfy: { ok: true }, telegram: { ok: true } });
    expect(calls).toHaveLength(2);
  });
});

describe("userChannels", () => {
  it("reads each User's own Settings, Telegram only with both its bot and chat", () => {
    setSettingsStore(memorySettingsStore());
    setStoredSetting("NTFY_TOPIC_URL", "https://ntfy.example/ann", 1);
    setStoredSetting("TELEGRAM_BOT_TOKEN", BOT, 1);
    setStoredSetting("TELEGRAM_BOT_TOKEN", BOT, 2);
    setStoredSetting("TELEGRAM_CHAT_ID", "42", 2);
    expect(userChannels(1)).toEqual({ ntfy: { url: "https://ntfy.example/ann", token: undefined } });
    expect(userChannels(2)).toEqual({ telegram: { botToken: BOT, chatId: "42" } });
    expect(userChannels(3)).toEqual({});
  });
});

describe("the channel Settings' checks", () => {
  it("knows a topic URL, a bot token and a chat ID", () => {
    expect(isNtfyTopicUrl("https://ntfy.sh/my-alerts")).toBe(true);
    expect(isNtfyTopicUrl("https://ntfy.sh/")).toBe(false);
    expect(isNtfyTopicUrl("ftp://ntfy.sh/a")).toBe(false);
    expect(isTelegramBotToken(BOT)).toBe(true);
    expect(isTelegramBotToken("nope")).toBe(false);
    expect(isTelegramChatId("-1001234567890")).toBe(true);
    expect(isTelegramChatId("@my_channel")).toBe(true);
    expect(isTelegramChatId("my channel")).toBe(false);
  });
});
