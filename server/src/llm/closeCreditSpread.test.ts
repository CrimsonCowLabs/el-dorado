import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

// A Credit Spread is closed the way a Broker fills it: one order at one net debit for both
// Legs, with no per-Leg price. Driven end to end through the seams the chat uses: the
// spread's id as the model sees it in GET /positions, the tool called by name through the
// real registry, and the Pending Action confirmed through the real confirm route with its
// payload as the body (as the Pending Actions panel sends it unedited).
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let actAs: (typeof import("../auth.js"))["actAs"];
let portfolioRouter: (typeof import("../routes/portfolio.js"))["portfolioRouter"];
let pendingActionsRouter: (typeof import("../routes/pendingActions.js"))["pendingActionsRouter"];
let aiToolRegistry: (typeof import("./aiTools.js"))["aiToolRegistry"];
let executeToolCall: (typeof import("./toolRegistry.js"))["executeToolCall"];
let portfolioId: string;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "close-credit-spread-test-"));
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
  db.prepare("DELETE FROM pending_actions").run();
  db.prepare("DELETE FROM transactions").run();
});

async function call(router: any, path: string, method: "get" | "post", params: Record<string, string>, body: unknown = {}) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]);
  if (!layer) throw new Error(`no route registered for ${method.toUpperCase()} ${path}`);
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), end: vi.fn().mockReturnThis() } as unknown as Response;
  const req = { params, body, query: {} } as unknown as Request;
  actAs()(req, res, () => {});
  await layer.route.stack[0].handle(req, res, () => {});
  return { status: (res.status as any).mock.calls[0]?.[0] ?? 200, body: (res.json as any).mock.calls[0]?.[0] };
}

const positions = async () => (await call(portfolioRouter, "/:id/positions", "get", { id: portfolioId })).body as any[];

/** Opens 2 NVDA 170/160 puts for a 2.50 net credit (4.00 - 1.50), and returns its spreadId as the model sees it. */
async function openNvdaSpread(): Promise<string> {
  await call(portfolioRouter, "/:id/credit-spreads", "post", { id: portfolioId }, {
    symbol: "NVDA", option_type: "PUT", expiration: "2027-01-15", quantity: 2,
    executed_at: "2026-11-02T15:00:00Z", short_strike: 170, short_price: 4.0, long_strike: 160, long_price: 1.5,
  });
  const [spread] = (await positions()).filter((p) => p.instrumentType === "CREDIT_SPREAD");
  expect(typeof spread?.spreadId).toBe("string");
  return spread.spreadId;
}

const proposeClose = (args: Record<string, unknown>) =>
  executeToolCall(aiToolRegistry, { name: "propose_close_credit_spread", arguments: args }, { userId: 1 }) as Promise<any>;

async function confirm(pendingActionId: number) {
  const { payload } = db.prepare("SELECT payload FROM pending_actions WHERE id = ?").get(pendingActionId) as { payload: string };
  return call(pendingActionsRouter, "/:id/pending-actions/:paId/confirm", "post", { id: portfolioId, paId: String(pendingActionId) }, JSON.parse(payload));
}

describe("closing a Credit Spread at one net debit through the AI", () => {
  it("closes the whole spread: no open spread, no stray Leg, P&L from the net credit less the net debit", async () => {
    const spreadId = await openNvdaSpread();

    const proposed = await proposeClose({ spread_id: spreadId, quantity: 2, price: 0.9, executed_at: "2026-12-10T15:00:00Z" });
    expect(proposed).toMatchObject({ ok: true });
    expect((await confirm(proposed.pendingActionId)).status).toBeLessThan(300);

    const after = await positions();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ instrumentType: "CREDIT_SPREAD", spreadId, quantity: 0 });
    expect(after[0].realizedPnl).toBeCloseTo((2.5 - 0.9) * 100 * 2);
  });

  it("closes part of the spread: the rest stays open, at its own net credit and max risk", async () => {
    const spreadId = await openNvdaSpread();

    const proposed = await proposeClose({ spread_id: spreadId, quantity: 1, price: 0.9, executed_at: "2026-12-10T15:00:00Z" });
    await confirm(proposed.pendingActionId);

    const after = await positions();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ instrumentType: "CREDIT_SPREAD", quantity: 1, shortQuantity: 1, longQuantity: 1 });
    expect(after[0].netCredit).toBeCloseTo(250);
    expect(after[0].maxRisk).toBeCloseTo(10 * 100 - 250);
    expect(after[0].realizedPnl).toBeCloseTo(160);
  });

  it("refuses to close more contracts than are open, and proposes nothing", async () => {
    const spreadId = await openNvdaSpread();

    const proposed = await proposeClose({ spread_id: spreadId, quantity: 3, price: 0.9, executed_at: "2026-12-10T15:00:00Z" });
    expect(proposed).toMatchObject({ ok: false });
    expect(db.prepare("SELECT COUNT(*) AS n FROM pending_actions").get()).toEqual({ n: 0 });
  });

  it("refuses a spread_id that is no open spread of this Portfolio", async () => {
    await openNvdaSpread();

    const proposed = await proposeClose({ spread_id: "no-such-spread", quantity: 1, price: 0.9, executed_at: "2026-12-10T15:00:00Z" });
    expect(proposed).toMatchObject({ ok: false });
  });
});
