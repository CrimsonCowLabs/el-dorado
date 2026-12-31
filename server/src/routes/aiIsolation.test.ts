import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// Each User's AI data is their own (ADR-0021, #62). Ann, the first Admin, chats with the AI on a
// screenshot: it saves a Memory Entry, the turn's Stored Image and Audit Log Entries are written,
// and she has a manual Portfolio with a Transaction and a Daily Valuation, and a Linked Portfolio.
// Bea, a second User, signs in to the same server: she sees none of Ann's chat, Memory Entries,
// Audit Log Entries or Stored Images, and her AI's tools answer her as if Ann's Portfolios didn't
// exist. The routers are mounted behind requireApiKey as index.ts mounts them, each User told
// apart by the Web Session the web proxy forwards, and the LLM Provider is a stubbed Anthropic.

const API_KEY = "ai-isolation-test-key";
const IN_CORE = new Date("2026-12-08T15:00:00.000Z");
/** Ann's screenshot, as the chat sends it. */
const ANN_IMAGE = Buffer.from("ann's brokerage statement screenshot").toString("base64");
const ANN_NOTE = "Ann prefers dividend stocks";

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let executeToolCall: (typeof import("../llm/toolRegistry.js"))["executeToolCall"];
let aiToolRegistry: (typeof import("../llm/aiTools.js"))["aiToolRegistry"];
let baseUrl: string;
let close: () => void;
const ANN = 1;
let bea: number;
let annManual: number;
let annLinked: number;
let annImageId: string;
let annMemoryId: number;

/** What the stubbed Anthropic answers next, one reply per call, and every request it was sent. */
const replies: unknown[] = [];
const providerRequests: Array<{ messages: unknown[] }> = [];
const realFetch = globalThis.fetch;

function anthropicReply(body: unknown) {
  return { ok: true, status: 200, headers: new Headers({ "content-type": "application/json" }), json: async () => body, text: async () => JSON.stringify(body) };
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-ai-isolation-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  delete process.env.LLM_PROVIDER;
  process.env.ANTHROPIC_API_KEY = "test-key";
  // The env key is Ann's, the first Admin's; Bea chats with it through Shared AI (#69).
  process.env.SHARED_AI = "true";
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { linkAccount } = await import("../linkedPortfolios.js");
  const { openDailyValuationStore } = await import("../dailyValuationStore.js");
  const { aiRouter } = await import("./ai.js");
  const { memoryRouter } = await import("./memory.js");
  const { auditLogRouter } = await import("./auditLog.js");
  const { imagesRouter } = await import("./images.js");
  ({ executeToolCall } = await import("../llm/toolRegistry.js"));
  ({ aiToolRegistry } = await import("../llm/aiTools.js"));

  const now = new Date().toISOString();
  const addUser = db.prepare("INSERT INTO users (username, password_hash, role, created_at, password_changed_at) VALUES (?, 'x', ?, ?, ?)");
  addUser.run("ann", "admin", now, now);
  bea = Number(addUser.run("bea", "user", now, now).lastInsertRowid);
  const sessions: Record<string, { id: number; role: "admin" | "user" }> = {
    "ann-session": { id: ANN, role: "admin" },
    "bea-session": { id: bea, role: "user" },
  };
  auth.setSessionUserLookup((id) => sessions[id] ?? null);
  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => true, broker: createPaperBroker({ now: () => IN_CORE }) });

  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith(baseUrl)) return realFetch(url, init);
    if (String(url).includes("api.anthropic.com")) {
      providerRequests.push(JSON.parse(String(init?.body)));
      return anthropicReply(replies.shift());
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });

  const app = express();
  app.use("/api/ai", auth.requireApiKey, express.json({ limit: "20mb" }), aiRouter);
  app.use("/api/memory", auth.requireApiKey, memoryRouter);
  app.use("/api/audit-log", auth.requireApiKey, auditLogRouter);
  app.use("/api/images", auth.requireApiKey, imagesRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();

  // Ann's Portfolios: "Main" with a Transaction and a Daily Valuation, and a Linked one.
  annManual = (db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number }).id;
  db.prepare(
    "INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at) VALUES (?, ?, 'AAPL', 'BUY', 3, 100, '2026-12-01T15:00:00Z')"
  ).run(annManual, ANN);
  openDailyValuationStore(db).save({
    portfolioId: annManual,
    date: "2026-12-07",
    value: 1300,
    cash: 1000,
    kind: "live",
    cashApproximate: false,
    incomplete: false,
    positions: [],
  });
  const linked = await linkAccount(brokerRegistry, { userId: ANN, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Ann's margin" });
  if (!linked.ok) throw new Error(linked.error);
  annLinked = linked.portfolio.id;

  // Ann chats on a screenshot, and the AI saves a Memory Entry.
  replies.push(
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "call_1", name: "write_memory", input: { content: ANN_NOTE } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Noted." }] }
  );
  const chat = await as("ann-session", "POST", "/api/ai/chat", {
    messages: [{ role: "user", content: [{ type: "text", text: "Remember what I like" }, { type: "image", mimeType: "image/png", data: ANN_IMAGE }] }],
  });
  expect(chat).toEqual({ status: 200, body: expect.objectContaining({ text: "Noted." }) });
  const annChat = db.prepare("SELECT detail FROM audit_log WHERE event_type = 'chat' AND user_id = ?").get(ANN) as { detail: string };
  annImageId = JSON.parse(annChat.detail).messages[0].content[1].id;
  annMemoryId = (db.prepare("SELECT id FROM memory_entries WHERE content = ?").get(ANN_NOTE) as { id: number }).id;
});

afterAll(() => {
  vi.unstubAllGlobals();
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.SHARED_AI;
});

async function as(session: string, method: string, path: string, body?: unknown) {
  const res = await realFetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Api-Key": API_KEY, "X-Session-Id": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get("content-type") ?? "";
  const text = await res.text();
  return { status: res.status, body: type.includes("json") && text ? JSON.parse(text) : text };
}
const asBea = (method: string, path: string, body?: unknown) => as("bea-session", method, path, body);
const asAnn = (method: string, path: string, body?: unknown) => as("ann-session", method, path, body);
/** A Tool Call as Bea's chat turn makes it. */
const beaCalls = (name: string, args: Record<string, unknown> = {}) => executeToolCall(aiToolRegistry, { name, arguments: args }, { userId: bea });

describe("another User's chat, Memory Entries, Audit Log and Stored Images (#62)", () => {
  it("are Ann's own", async () => {
    expect((await asAnn("GET", "/api/memory")).body).toEqual([expect.objectContaining({ id: annMemoryId, content: ANN_NOTE })]);
    const annLog = (await asAnn("GET", "/api/audit-log")).body as Array<{ event_type: string }>;
    expect(annLog.map((e) => e.event_type).sort()).toEqual(["chat", "memory_write", "tool_call"]);
    expect((await asAnn("GET", `/api/images/${annImageId}`)).status).toBe(200);
  });

  it("aren't listed for Bea", async () => {
    expect(await asBea("GET", "/api/memory")).toEqual({ status: 200, body: [] });
    expect(await asBea("GET", "/api/audit-log")).toEqual({ status: 200, body: [] });
    for (const type of ["chat", "tool_call", "memory_write"]) {
      expect(await asBea("GET", `/api/audit-log?event_type=${type}`)).toEqual({ status: 200, body: [] });
    }
  });

  it("can't be read or deleted by Bea", async () => {
    expect((await asBea("GET", `/api/images/${annImageId}`)).status).toBe(404);
    await asBea("DELETE", `/api/memory/${annMemoryId}`);
    expect(db.prepare("SELECT COUNT(*) AS n FROM memory_entries WHERE id = ?").get(annMemoryId)).toEqual({ n: 1 });
  });

  it("aren't seen by Bea's AI: her search_memory finds none of Ann's notes", async () => {
    expect(await beaCalls("search_memory")).toEqual({ ok: true, entries: [] });
    expect(await beaCalls("search_memory", { query: "dividend" })).toEqual({ ok: true, entries: [] });
  });

  it("can't be named in Bea's chat: a Stored Image is sent only as the image itself", async () => {
    providerRequests.length = 0;
    const chat = await asBea("POST", "/api/ai/chat", {
      messages: [{ role: "user", content: [{ type: "text", text: "What's in this?" }, { type: "image-ref", id: annImageId, mimeType: "image/png" }] }],
    });
    expect(chat.status).toBe(400);
    expect(providerRequests).toEqual([]);
  });

  it("don't take in Bea's own chat, which is logged as hers", async () => {
    replies.push({ stop_reason: "end_turn", content: [{ type: "text", text: "Hello, Bea." }] });
    expect((await asBea("POST", "/api/ai/chat", { messages: [{ role: "user", content: "Hello" }] })).status).toBe(200);

    const beaLog = (await asBea("GET", "/api/audit-log")).body as Array<{ event_type: string; user_id: number }>;
    expect(beaLog).toEqual([expect.objectContaining({ event_type: "chat", user_id: bea })]);
    expect(((await asAnn("GET", "/api/audit-log?event_type=chat")).body as unknown[]).length).toBe(1);
  });
});

describe("another User's Portfolios, to Bea's AI's tools (#62)", () => {
  it("aren't looked up or valued", async () => {
    expect(await beaCalls("get_transaction_history")).toEqual({ ok: false, error: "no portfolio exists to look up transactions for" });
    const history = (await beaCalls("get_valuation_history", { range: "ALL" })) as { ok: true; portfolios: unknown[]; total: { days: number } };
    expect(history.portfolios).toEqual([]);
    expect(history.total.days).toBe(0);
  });

  it("can't be proposed against, by name or id, nor are they named in the refusal", async () => {
    expect(await beaCalls("propose_transaction", { operation: "ADD", symbol: "MSFT", side: "BUY", quantity: 1, price: 1, executed_at: "2026-12-02T15:00:00Z" })).toEqual({
      ok: false,
      error: "no portfolio exists to propose a transaction against",
    });
    const refusals = [
      await beaCalls("propose_cash_balance", { portfolio: "Main", cash: 1 }),
      await beaCalls("propose_cash_balance", { portfolio: annManual, cash: 1 }),
      await beaCalls("propose_statement_import", { portfolio: annManual, date: "2026-12-01", holdings: [], cash: 5 }),
      await beaCalls("propose_order", {
        portfolio: annLinked,
        legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1 }],
        type: "limit",
        timeInForce: "day",
        limitPrice: 150,
      }),
      await beaCalls("propose_order", { portfolio: "Ann's margin", legs: [], type: "market", timeInForce: "day" }),
    ];
    for (const refusal of refusals) {
      expect(refusal).toMatchObject({ ok: false, error: expect.stringMatching(/^no Portfolio/) });
      expect(JSON.stringify(refusal)).not.toMatch(new RegExp(`id (${annManual}|${annLinked})\\)`));
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM pending_actions").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM pending_orders").get()).toEqual({ n: 0 });
  });

  it("leave Bea's AI working on her own", async () => {
    const own = Number(db.prepare("INSERT INTO portfolios (name, user_id) VALUES ('Main', ?)").run(bea).lastInsertRowid);
    db.prepare(
      "INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at) VALUES (?, ?, 'MSFT', 'BUY', 2, 50, '2026-12-02T15:00:00Z')"
    ).run(own, bea);

    expect(await beaCalls("get_transaction_history")).toEqual({ ok: true, transactions: [expect.objectContaining({ portfolio_id: own, symbol: "MSFT" })] });
    expect(await beaCalls("propose_cash_balance", { portfolio: "Main", cash: 7 })).toMatchObject({ ok: true, portfolio: "Main", cash: 7 });
    expect(db.prepare("SELECT portfolio_id, user_id FROM pending_actions").all()).toEqual([{ portfolio_id: own, user_id: bea }]);
    expect(await beaCalls("write_memory", { content: "Bea likes bonds" })).toMatchObject({ ok: true });
    expect(((await beaCalls("search_memory")) as { entries: Array<{ content: string }> }).entries.map((e) => e.content)).toEqual(["Bea likes bonds"]);

    // Her AI's activity is in her Audit Log, and none of it in Ann's.
    const beaTypes = ((await asBea("GET", "/api/audit-log")).body as Array<{ event_type: string }>).map((e) => e.event_type);
    expect(beaTypes).toEqual(expect.arrayContaining(["pending_action", "memory_write"]));
    expect(((await asAnn("GET", "/api/memory")).body as unknown[]).length).toBe(1);
    expect(((await asAnn("GET", "/api/audit-log?event_type=pending_action")).body as unknown[]).length).toBe(0);
  });
});

describe("the settings, to each User's AI's get_settings (#220)", () => {
  // Real-looking secrets of Ann's: none of them, nor any part of one, may reach a tool result,
  // a prompt or an Audit Log Entry (ADR-0030).
  const FINNHUB = "c9fin8hub7key6Qw5Er4Ty3Ui";
  const GROQ = "gsk_T5yU8iO2pA4sD6fG9hJ1kL3";
  const BROKER_PASSWORD = "Tasty-Pa55word-Q9z!x7Lm";
  const SECRETS = [FINNHUB, GROQ, BROKER_PASSWORD];
  let catalogue: typeof import("../settingsCatalogue.js");
  let config: typeof import("../config.js");

  beforeAll(async () => {
    config = await import("../config.js");
    catalogue = await import("../settingsCatalogue.js");
    const { definePluginSetting } = await import("../plugins/settings.js");
    config.setSettingsStore(config.openSettingsStore(db));
    catalogue.setInstalledPlugins([
      {
        name: "@crimsoncowlabs/el-dorado-plugin-tastytrade",
        id: "tastytrade",
        description: "",
        enabledByDefault: true,
        trades: true,
        settings: [
          definePluginSetting({ key: "username", label: "Username", type: "text", perUser: true }),
          definePluginSetting({ key: "password", label: "Password", type: "secret", perUser: true }),
        ],
      },
    ]);
    config.setStoredSetting("FINNHUB_API_KEY", FINNHUB);
    config.setStoredSetting("GROQ_API_KEY", GROQ, ANN);
    config.setStoredUserPluginSetting(ANN, "tastytrade", "password", BROKER_PASSWORD);
  });

  afterAll(() => {
    catalogue.setInstalledPlugins([]);
    config.setSettingsStore(null);
  });

  /** One chat turn in which the AI reads every settings item, and what it was sent and logged. */
  async function readsSettings(as: typeof asAnn, userId: number) {
    providerRequests.length = 0;
    replies.push(
      { stop_reason: "tool_use", content: [{ type: "tool_use", id: "call_s", name: "get_settings", input: {} }] },
      { stop_reason: "end_turn", content: [{ type: "text", text: "Trading is on: [Trading Switch](/settings/trading-switch)" }] }
    );
    const chat = await as("POST", "/api/ai/chat", { messages: [{ role: "user", content: "Is trading on?" }] });
    expect(chat.status).toBe(200);
    const call = db
      .prepare("SELECT detail FROM audit_log WHERE user_id = ? AND event_type = 'tool_call' ORDER BY id DESC LIMIT 1")
      .get(userId) as { detail: string };
    const result = JSON.parse(call.detail).result as { ok: true; items: Array<{ id: string; group: string; link: string }> };
    const log = JSON.stringify(db.prepare("SELECT summary, detail FROM audit_log WHERE user_id = ?").all(userId));
    return { result, prompts: JSON.stringify(providerRequests), log };
  }

  it("give an Admin every item with its link, and no secret's value in the result, the prompt or the Audit Log", async () => {
    const { result, prompts, log } = await readsSettings(asAnn, ANN);
    expect(result.items.map((i) => i.id)).toEqual(expect.arrayContaining(["trading-switch", "brokers/tastytrade", "finnhub", "plugins/tastytrade"]));
    expect(result.items.find((i) => i.id === "trading-switch")?.link).toBe("/settings/trading-switch");
    expect(prompts).toContain("/settings/finnhub");
    for (const text of [JSON.stringify(result), prompts, log]) {
      for (const secret of SECRETS) {
        for (let i = 0; i + 6 <= secret.length; i++) expect(text).not.toContain(secret.slice(i, i + 6));
      }
    }
  });

  it("never give a User who isn't an Admin a Server item, in the result or the prompt", async () => {
    const { result, prompts, log } = await readsSettings(asBea, bea);
    expect(result.items.length).toBeGreaterThan(0);
    expect(result.items.every((i) => i.group === "Personal")).toBe(true);
    for (const text of [prompts, log]) {
      expect(text).not.toMatch(/\/settings\/(finnhub|license-key|sign-up|users|shared-ai|bargo|plugins\/)/);
    }
    expect(await beaCalls("get_settings", { item: "finnhub" })).toEqual(await beaCalls("get_settings", { item: "nothing-like-it" }));
    for (const secret of SECRETS) expect(prompts + log).not.toContain(secret);
  });
});
