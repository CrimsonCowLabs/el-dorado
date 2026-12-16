import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

// Fills a brokerage screenshot shows as already filled are Recorded Fills (ADR-0023): written to
// the ledger at once, no review, each undoable. Driven through the seams the chat uses: the tool
// called by name through the real registry, with the conversation's screenshot flag as the chat
// route passes it, then GET /positions and the real undo route.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let actAs: (typeof import("../auth.js"))["actAs"];
let portfolioRouter: (typeof import("../routes/portfolio.js"))["portfolioRouter"];
let pendingActionsRouter: (typeof import("../routes/pendingActions.js"))["pendingActionsRouter"];
let aiToolRegistry: (typeof import("./aiTools.js"))["aiToolRegistry"];
let executeToolCall: (typeof import("./toolRegistry.js"))["executeToolCall"];
let portfolioId: string;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "record-broker-fills-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ actAs } = await import("../auth.js"));
  ({ portfolioRouter } = await import("../routes/portfolio.js"));
  ({ pendingActionsRouter } = await import("../routes/pendingActions.js"));
  ({ aiToolRegistry } = await import("./aiTools.js"));
  ({ executeToolCall } = await import("./toolRegistry.js"));
  portfolioId = String((db.prepare("SELECT id FROM portfolios LIMIT 1").get() as { id: number }).id);
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  db.prepare("DELETE FROM spread_closes").run();
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM pending_actions").run();
});

async function call(router: any, path: string, method: "get" | "post", params: Record<string, string>, body: unknown = {}, query: Record<string, string> = {}) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]);
  if (!layer) throw new Error(`no route registered for ${method.toUpperCase()} ${path}`);
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), end: vi.fn().mockReturnThis() } as unknown as Response;
  const req = { params, body, query } as unknown as Request;
  actAs()(req, res, () => {});
  await layer.route.stack[0].handle(req, res, () => {});
  return { status: (res.status as any).mock.calls[0]?.[0] ?? 200, body: (res.json as any).mock.calls[0]?.[0] };
}

const positions = async () => (await call(portfolioRouter, "/:id/positions", "get", { id: portfolioId })).body as any[];
const nvdaSpread = async () => (await positions()).find((p) => p.instrumentType === "CREDIT_SPREAD" && p.symbol === "NVDA");

/** Opens 10 NVDA 170/165 puts, as the owner's real one was, and returns its spreadId. */
async function openNvdaSpread(): Promise<string> {
  await call(portfolioRouter, "/:id/credit-spreads", "post", { id: portfolioId }, {
    symbol: "NVDA", option_type: "PUT", expiration: "2026-12-18", quantity: 10,
    executed_at: "2026-11-06T00:00:00.000Z", short_strike: 170, short_price: 2.4948, long_strike: 165, long_price: 1.9451,
  });
  return (await nvdaSpread()).spreadId;
}

const record = (fills: unknown[], conversationHasImage = true) =>
  executeToolCall(aiToolRegistry, { name: "record_broker_fills", arguments: { fills } }, { userId: 1, conversationHasImage }) as Promise<any>;

// The screenshot's rows: "NVDA Filled 10 @ 5.03 Buy 10 Dec-18-26 165/170 Put Vertical", and a stock buy.
const nvdaClose = (spread_id: string) => ({ kind: "SPREAD_CLOSE", spread_id, quantity: 10, price: 5.03, executed_at: "2026-12-11T13:17:08" });
const amdBuy = {
  kind: "TRANSACTION", symbol: "AMD", side: "BUY", quantity: 20, price: 140.5, executed_at: "2026-12-12T10:00:00", instrument_type: "EQUITY",
};

const statuses = () => db.prepare("SELECT status, COUNT(*) AS n FROM pending_actions GROUP BY status ORDER BY status").all();

describe("record_broker_fills", () => {
  it("closes a spread the screenshot shows filled at once: no Pending Action to confirm", async () => {
    const spreadId = await openNvdaSpread();

    const result = await record([nvdaClose(spreadId)]);

    expect(result).toMatchObject({ ok: true, recorded: [expect.objectContaining({ kind: "SPREAD_CLOSE" })], skipped: [] });
    expect(await nvdaSpread()).toMatchObject({ quantity: 0 });
    expect((await nvdaSpread()).realizedPnl).toBeCloseTo((2.4948 - 1.9451 - 5.03) * 100 * 10);
    expect(statuses()).toEqual([{ status: "applied", n: 1 }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type = 'pending_action' AND summary LIKE 'recorded%'").get()).toEqual({ n: 1 });
  });

  it("records a filled trade as a Transaction at once", async () => {
    const result = await record([amdBuy]);

    expect(result).toMatchObject({ ok: true, recorded: [expect.objectContaining({ kind: "TRANSACTION" })] });
    expect(await positions()).toEqual([expect.objectContaining({ symbol: "AMD", quantity: 20, avgCost: 140.5 })]);
    expect(db.prepare("SELECT source FROM transactions").all()).toEqual([{ source: "ai" }]);
  });

  it("records nothing again when the same screenshot is sent twice", async () => {
    const spreadId = await openNvdaSpread();
    await record([nvdaClose(spreadId), amdBuy]);

    const again = await record([nvdaClose(spreadId), amdBuy]);

    expect(again).toMatchObject({ ok: true, recorded: [], skipped: [expect.anything(), expect.anything()] });
    expect(db.prepare("SELECT COUNT(*) AS n FROM spread_closes").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE symbol = 'AMD'").get()).toEqual({ n: 1 });
    expect(statuses()).toEqual([{ status: "applied", n: 2 }]);
  });

  it("refuses without a screenshot in the conversation, and writes nothing", async () => {
    const spreadId = await openNvdaSpread();

    const result = await record([nvdaClose(spreadId)], false);

    expect(result).toMatchObject({ ok: false });
    expect(await nvdaSpread()).toMatchObject({ quantity: 10 });
    expect(statuses()).toEqual([]);
  });

  it("can be undone: the write is gone, and it can't be undone twice", async () => {
    const spreadId = await openNvdaSpread();
    const { recorded } = await record([nvdaClose(spreadId)]);
    const undo = () => call(pendingActionsRouter, "/:id/pending-actions/:paId/undo", "post", { id: portfolioId, paId: String(recorded[0].appliedActionId) });

    expect((await undo()).status).toBe(200);
    expect(await nvdaSpread()).toMatchObject({ quantity: 10, realizedPnl: 0 });
    expect(statuses()).toEqual([{ status: "undone", n: 1 }]);

    expect((await undo()).status).toBe(404);
  });

  it("lists Recorded Fills for the Pending Actions panel's undo", async () => {
    await record([amdBuy]);

    const { body } = await call(pendingActionsRouter, "/:id/pending-actions", "get", { id: portfolioId }, {}, { status: "applied" });

    expect(body).toEqual([expect.objectContaining({ operation: "ADD", status: "applied" })]);
  });
});
