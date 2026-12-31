import { describe, expect, it, vi } from "vitest";
import type { Fetch } from "./delivery.js";
import {
  blockedAddress,
  fillPlaceholders,
  sendWebhook,
  WEBHOOK_ATTEMPTS,
  WEBHOOK_RETRY_DELAYS_MS,
  webhookProblem,
  webhookRequestBody,
  type WebhookPayload,
} from "./webhook.js";

// A Price Alert's webhook (#197), with a fake fetch, DNS lookup and wait: nothing here leaves the test.
const payload: WebhookPayload = {
  alertId: "a1",
  symbol: "AAPL",
  message: 'AAPL is above 200.00: 201.5 from Nasdaq, real-time. "Breakout"',
  price: 201.5,
  source: "Nasdaq",
  delayed: false,
  interval: "1h",
  barTime: Date.parse("2026-12-29T14:30:00Z"),
  firedAt: Date.parse("2026-12-29T15:01:02.345Z"),
};

type Answer = Error | { status: number; headers?: Record<string, string> };
function fakeFetch(...answers: Answer[]) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = answers.length > 1 ? answers.shift()! : answers[0];
    if (next instanceof Error) throw next;
    return new Response(null, next);
  });
  return { fetch: fn as unknown as Fetch, calls };
}
const lan = async () => ["192.168.1.20"];
const noWait = async () => {};

describe("the placeholders", () => {
  it("fills TradingView's names and leaves any other as written", () => {
    expect(fillPlaceholders("{{ticker}} {{close}} {{time}} {{timenow}} {{interval}} {{exchange}} {{plot_0}} {{ ticker }}", payload)).toBe(
      "AAPL 201.5 2026-12-29T14:30:00Z 2026-12-29T15:01:02Z 60 {{exchange}} {{plot_0}} {{ ticker }}"
    );
  });

  it("writes a Bar Interval as TradingView does", () => {
    const at = (interval: string) => fillPlaceholders("{{interval}}", { ...payload, interval });
    expect(["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M"].map(at)).toEqual(["1", "5", "15", "30", "60", "240", "1D", "1W", "1M"]);
    // Custom ones (#207) too.
    expect(["3m", "2h", "2D", "3W"].map(at)).toEqual(["3", "120", "2D", "3W"]);
  });

  it("sends El Dorado's own JSON when the body is empty, and JSON as JSON, anything else as text", () => {
    const own = webhookRequestBody({ url: "http://x.lan/", body: "  " }, payload);
    expect(own.contentType).toBe("application/json");
    expect(JSON.parse(own.body)).toEqual({
      source: "el-dorado",
      alertId: "a1",
      ticker: "AAPL",
      message: payload.message,
      close: 201.5,
      priceSource: "Nasdaq",
      delayed: false,
      interval: "60",
      time: "2026-12-29T14:30:00Z",
      timenow: "2026-12-29T15:01:02Z",
    });
    expect(webhookRequestBody({ url: "http://x.lan/", body: '{"s":"{{ticker}}","p":{{close}}}' }, payload)).toEqual({
      body: '{"s":"AAPL","p":201.5}',
      contentType: "application/json",
    });
    expect(webhookRequestBody({ url: "http://x.lan/", body: "buy {{ticker}}" }, payload).contentType).toBe("text/plain; charset=utf-8");
  });
});

describe("what a webhook may be", () => {
  it("takes http(s) URLs, the User's LAN and loopback included", () => {
    for (const url of ["https://hooks.example.com/x", "http://192.168.1.20:5678/webhook", "http://localhost:8123/api", "http://[::1]:80/"]) {
      expect(webhookProblem({ url, body: "" })).toBeNull();
    }
  });

  it("refuses other schemes, credentials, link-local and unspecified addresses, and a body too long", () => {
    for (const url of ["ftp://x.example/", "javascript:alert(1)", "not a url", "", "http://a:b@x.example/", "http://169.254.169.254/", "http://[fe80::1]/", "http://0.0.0.0/", "http://[::ffff:169.254.169.254]/"]) {
      expect(webhookProblem({ url, body: "" })).not.toBeNull();
    }
    expect(webhookProblem({ url: "https://x.example/", body: "x".repeat(4001) })).toMatch(/4000/);
    expect(webhookProblem({ url: "https://x.example/" })).not.toBeNull();
  });

  it("knows the blocked addresses, IPv4-mapped ones too", () => {
    expect(["169.254.169.254", "::ffff:169.254.169.254", "::ffff:a9fe:a9fe", "0:0:0:0:0:ffff:a9fe:a9fe", "fe80::1", "0.0.0.0", "::"].every(blockedAddress)).toBe(true);
    expect(["127.0.0.1", "10.0.0.1", "192.168.1.1", "::1", "8.8.8.8", "::ffff:c0a8:114", "::ffff:192.168.1.20"].some(blockedAddress)).toBe(false);
  });
});

describe("sendWebhook", () => {
  it("POSTs once, follows no redirect and has a timeout", async () => {
    const { fetch, calls } = fakeFetch({ status: 200 });
    expect(await sendWebhook({ url: "http://n8n.lan/hook", body: "" }, payload, { fetch, lookup: lan, sleep: noWait })).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("tries a failure that may pass again, a bounded number of times, waiting between", async () => {
    const sleep = vi.fn(async (_ms: number) => {});
    const { fetch, calls } = fakeFetch({ status: 502 });
    const result = await sendWebhook({ url: "http://n8n.lan/hook", body: "" }, payload, { fetch, lookup: lan, sleep });
    expect(result).toEqual({ ok: false, error: `the webhook answered 502 (tried ${WEBHOOK_ATTEMPTS} times)` });
    expect(calls).toHaveLength(WEBHOOK_ATTEMPTS);
    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([...WEBHOOK_RETRY_DELAYS_MS]);
  });

  it("stops trying once a try works", async () => {
    const { fetch, calls } = fakeFetch(new TypeError("fetch failed"), { status: 204 });
    expect(await sendWebhook({ url: "http://n8n.lan/hook", body: "" }, payload, { fetch, lookup: lan, sleep: noWait })).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it("never tries again a refusal or a redirect", async () => {
    for (const status of [400, 404, 302]) {
      const { fetch, calls } = fakeFetch({ status, headers: status === 302 ? { location: "http://169.254.169.254/" } : {} });
      const result = await sendWebhook({ url: "http://n8n.lan/hook", body: "" }, payload, { fetch, lookup: lan, sleep: noWait });
      expect(result.ok).toBe(false);
      expect(calls).toHaveLength(1);
    }
  });

  it("never sends to a host that resolves to a link-local address, nor names the URL in its error", async () => {
    const { fetch, calls } = fakeFetch({ status: 200 });
    const result = await sendWebhook({ url: "http://meta.example/secret-token", body: "" }, payload, {
      fetch,
      lookup: async () => ["10.0.0.2", "169.254.169.254"],
      sleep: noWait,
    });
    expect(result.ok).toBe(false);
    expect(calls).toEqual([]);
    expect(JSON.stringify(result)).not.toContain("secret-token");
  });

  it("says a connection's failure by its code", async () => {
    const refused = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    const { fetch } = fakeFetch(refused);
    const result = await sendWebhook({ url: "http://n8n.lan/hook", body: "" }, payload, { fetch, lookup: lan, sleep: noWait, attempts: 1 });
    expect(result).toEqual({ ok: false, error: "couldn't connect (ECONNREFUSED)" });
  });
});
