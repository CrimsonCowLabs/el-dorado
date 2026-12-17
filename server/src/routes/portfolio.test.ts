import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import type { NasdaqChain, NasdaqOptionRow } from "../providers/nasdaq.js";

// GET /:id/positions/evaluate-credit-spread (issue eodgooch/OpenTerminal#92) calls into
// routes/market.js's getOptionChain for live option data -- mocked here so
// these route-level tests never make a real network/provider call, matching
// market.test.ts's own vi.mock pattern for
// cross-module reuse (see that file's comment on why).
const { getOptionChainMock } = vi.hoisted(() => ({
  getOptionChainMock: vi.fn(),
}));
vi.mock("./market.js", () => ({ getOptionChain: getOptionChainMock }));

// db.ts reads DATA_DIR at import time and opens a real sqlite file there, so
// point it at a throwaway directory instead of the app's real data/ folder,
// before dynamically importing db.js (and portfolio.js, which imports it).
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let portfolioRouter: (typeof import("./portfolio.js"))["portfolioRouter"];
let heldCreditSpreadPairs: (typeof import("../positions.js"))["heldCreditSpreadPairs"];
let EVERY_USER: (typeof import("../positions.js"))["EVERY_USER"];
let portfolioId: number;
let actAs: (typeof import("../auth.js"))["actAs"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "bloomber-portfolio-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ actAs } = await import("../auth.js"));
  ({ portfolioRouter } = await import("./portfolio.js"));
  ({ heldCreditSpreadPairs, EVERY_USER } = await import("../positions.js"));
  const portfolio = db.prepare("SELECT id FROM portfolios LIMIT 1").get() as { id: number };
  portfolioId = portfolio.id;
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

function fakeRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function getHandler(path: string, method: "get" | "post" | "delete" = "get") {
  const layer = (portfolioRouter as any).stack.find(
    (l: any) => l.route?.path === path && l.route?.methods?.[method]
  );
  if (!layer) throw new Error(`no route registered for ${method.toUpperCase()} ${path}`);
  const handle = layer.route.stack[0].handle as (req: Request, res: Response, next: () => void) => unknown;
  // Each request acts for the first Admin, whose the seeded Portfolio is, as requireApiKey would make it.
  return (req: Request, res: Response, next: () => void) => {
    actAs()(req, res, () => {});
    return handle(req, res, next);
  };
}

describe("POST /:id/transactions", () => {
  it("accepts a valid OPTION transaction and reflects the option fields in the response", async () => {
    const handler = getHandler("/:id/transactions", "post");
    const req = {
      params: { id: String(portfolioId) },
      body: {
        symbol: "aapl",
        side: "BUY",
        quantity: 2,
        price: 3.5,
        executed_at: "2026-01-01T00:00:00Z",
        instrument_type: "OPTION",
        option_type: "CALL",
        strike: 150,
        expiration: "2026-06-19",
      },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(201);
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toMatchObject({
      symbol: "AAPL",
      instrument_type: "OPTION",
      option_type: "CALL",
      strike: 150,
      expiration: "2026-06-19",
    });
  });

  it("rejects an OPTION transaction missing option_type/strike/expiration with 400", async () => {
    const handler = getHandler("/:id/transactions", "post");
    const req = {
      params: { id: String(portfolioId) },
      body: {
        symbol: "aapl",
        side: "BUY",
        quantity: 1,
        price: 3.5,
        executed_at: "2026-01-01T00:00:00Z",
        instrument_type: "OPTION",
      },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("accepts an EQUITY transaction with stray option fields and nulls them out", async () => {
    const handler = getHandler("/:id/transactions", "post");
    const req = {
      params: { id: String(portfolioId) },
      body: {
        symbol: "msft",
        side: "BUY",
        quantity: 5,
        price: 300,
        executed_at: "2026-01-02T00:00:00Z",
        option_type: "CALL",
        strike: 150,
        expiration: "2026-06-19",
      },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(201);
    const body = (res.json as any).mock.calls[0][0];
    expect(body.instrument_type).toBe("EQUITY");
    expect(body.option_type).toBeNull();
    expect(body.strike).toBeNull();
    expect(body.expiration).toBeNull();

    const row = db
      .prepare("SELECT * FROM transactions WHERE id = ?")
      .get(body.id) as Record<string, unknown>;
    expect(row.option_type).toBeNull();
    expect(row.strike).toBeNull();
    expect(row.expiration).toBeNull();
  });

  it("accepts an EQUITY transaction with a stray non-positive strike instead of 400ing", async () => {
    const handler = getHandler("/:id/transactions", "post");
    const req = {
      params: { id: String(portfolioId) },
      body: {
        symbol: "zerostrike",
        side: "BUY",
        quantity: 1,
        price: 10,
        executed_at: "2026-01-03T00:00:00Z",
        instrument_type: "EQUITY",
        strike: 0,
      },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(201);
    const body = (res.json as any).mock.calls[0][0];
    expect(body.strike).toBeNull();
  });
});

describe("GET /:id/positions", () => {
  it("keeps an EQUITY position and an OPTION position on the same underlying separate", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "sepeq",
          side: "BUY",
          quantity: 10,
          price: 50,
          executed_at: "2026-02-01T00:00:00Z",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "sepeq",
          side: "BUY",
          quantity: 1,
          price: 4,
          executed_at: "2026-02-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 55,
          expiration: "2026-12-18",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});

    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;
    const sepeqPositions = positions.filter((p) => p.symbol === "SEPEQ");
    expect(sepeqPositions).toHaveLength(2);
    expect(sepeqPositions.some((p) => p.instrumentType === "EQUITY")).toBe(true);
    expect(sepeqPositions.some((p) => p.instrumentType === "OPTION")).toBe(true);
  });

  it("keeps two OPTION positions with different strikes (same symbol/type/expiration) separate", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "strk",
          side: "BUY",
          quantity: 1,
          price: 2,
          executed_at: "2026-03-01T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "PUT",
          strike: 100,
          expiration: "2026-09-18",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "strk",
          side: "BUY",
          quantity: 1,
          price: 2,
          executed_at: "2026-03-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "PUT",
          strike: 110,
          expiration: "2026-09-18",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});

    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;
    const strkPositions = positions.filter((p) => p.symbol === "STRK");
    expect(strkPositions).toHaveLength(2);
    expect(strkPositions.map((p) => p.strike).sort()).toEqual([100, 110]);
  });

  it("applies the 100x multiplier to realizedPnl for an OPTION partial sell, and exposes multiplier per row", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    // Buy 2 contracts @ $3.00 premium, then sell 1 contract @ $4.00 premium.
    // realizedPnl = (4.00 - 3.00) * 1 * 100 = $100
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "pnlopt",
          side: "BUY",
          quantity: 2,
          price: 3.0,
          executed_at: "2026-04-01T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 200,
          expiration: "2026-11-20",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "pnlopt",
          side: "SELL",
          quantity: 1,
          price: 4.0,
          executed_at: "2026-04-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 200,
          expiration: "2026-11-20",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    // Equity row to check multiplier: 1 for EQUITY.
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "pnleq",
          side: "BUY",
          quantity: 1,
          price: 10,
          executed_at: "2026-04-01T00:00:00Z",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});

    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;
    const optPosition = positions.find((p) => p.symbol === "PNLOPT");
    const eqPosition = positions.find((p) => p.symbol === "PNLEQ");

    expect(optPosition).toBeDefined();
    expect(optPosition?.multiplier).toBe(100);
    expect(optPosition?.realizedPnl).toBeCloseTo(100, 5);
    expect(optPosition?.quantity).toBe(1);

    expect(eqPosition).toBeDefined();
    expect(eqPosition?.multiplier).toBe(1);
  });

  it("still reports a closed Position (quantity 0) with its realized gain or loss (#105)", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");
    for (const [side, price, executed_at] of [
      ["BUY", 10, "2026-04-01T00:00:00Z"],
      ["SELL", 13, "2026-04-02T00:00:00Z"],
    ] as const) {
      await postHandler(
        { params: { id: String(portfolioId) }, body: { symbol: "closedeq", side, quantity: 5, price, executed_at } } as unknown as Request,
        fakeRes(),
        () => {}
      );
    }

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});
    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(positions.find((p) => p.symbol === "CLOSEDEQ")).toMatchObject({ quantity: 0, realizedPnl: 15 });
  });

  it("does not merge a crafted EQUITY symbol with a real OPTION position's composite key", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    // A real OPTION position: symbol "A", PUT, strike 1, expiration "X".
    // A naive `${symbol}|${option_type}|${strike}|${expiration}` join would
    // produce the same string "A|PUT|1|X" for an EQUITY symbol literally
    // equal to that joined string, so post one of those too and confirm
    // they land as two distinct positions, not merged into one.
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "a",
          side: "BUY",
          quantity: 1,
          price: 2,
          executed_at: "2026-05-01T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "PUT",
          strike: 1,
          expiration: "X",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "a|put|1|x",
          side: "BUY",
          quantity: 1,
          price: 10,
          executed_at: "2026-05-02T00:00:00Z",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});

    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;
    const optPosition = positions.find((p) => p.symbol === "A" && p.instrumentType === "OPTION");
    const eqPosition = positions.find((p) => p.symbol === "A|PUT|1|X");

    expect(optPosition).toBeDefined();
    expect(optPosition?.avgCost).toBe(2);
    expect(eqPosition).toBeDefined();
    expect(eqPosition?.avgCost).toBe(10);
  });
});

describe("POST /:id/credit-spreads", () => {
  function validSpreadBody() {
    return {
      symbol: "spy",
      option_type: "CALL",
      expiration: "2026-12-18",
      quantity: 1,
      executed_at: "2026-06-01T00:00:00Z",
      short_strike: 450,
      short_price: 5,
      long_strike: 460,
      long_price: 2,
    };
  }

  it("writes two linked transaction rows (SELL short leg, BUY long leg) sharing one spread_id", async () => {
    const handler = getHandler("/:id/credit-spreads", "post");
    const req = { params: { id: String(portfolioId) }, body: validSpreadBody() } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(201);
    const body = (res.json as any).mock.calls[0][0];
    expect(typeof body.spread_id).toBe("string");
    expect(body.spread_id.length).toBeGreaterThan(0);
    expect(body.legs).toHaveLength(2);

    const shortLeg = body.legs.find((l: any) => l.side === "SELL");
    const longLeg = body.legs.find((l: any) => l.side === "BUY");
    expect(shortLeg).toMatchObject({
      symbol: "SPY",
      side: "SELL",
      instrument_type: "OPTION",
      option_type: "CALL",
      strike: 450,
      price: 5,
      expiration: "2026-12-18",
      spread_id: body.spread_id,
    });
    expect(longLeg).toMatchObject({
      symbol: "SPY",
      side: "BUY",
      instrument_type: "OPTION",
      option_type: "CALL",
      strike: 460,
      price: 2,
      expiration: "2026-12-18",
      spread_id: body.spread_id,
    });

    // Persisted rows actually share the spread_id in the DB, not just the response.
    const rows = db
      .prepare("SELECT * FROM transactions WHERE spread_id = ? ORDER BY side")
      .all(body.spread_id) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
  });

  it("rejects a request where the two strikes match with 400 and writes nothing", async () => {
    const handler = getHandler("/:id/credit-spreads", "post");
    const body = { ...validSpreadBody(), long_strike: 450 };
    const req = { params: { id: String(portfolioId) }, body } as unknown as Request;
    const res = fakeRes();

    const before = db.prepare("SELECT COUNT(*) AS n FROM transactions").get() as { n: number };
    await handler(req, res, () => {});
    const after = db.prepare("SELECT COUNT(*) AS n FROM transactions").get() as { n: number };

    expect(res.status).toHaveBeenCalledWith(400);
    expect(after.n).toBe(before.n);
  });

  it("rejects a net-debit request (short price <= long price) with 400 and writes nothing", async () => {
    const handler = getHandler("/:id/credit-spreads", "post");
    const body = { ...validSpreadBody(), short_price: 2, long_price: 5 };
    const req = { params: { id: String(portfolioId) }, body } as unknown as Request;
    const res = fakeRes();

    const before = db.prepare("SELECT COUNT(*) AS n FROM transactions").get() as { n: number };
    await handler(req, res, () => {});
    const after = db.prepare("SELECT COUNT(*) AS n FROM transactions").get() as { n: number };

    expect(res.status).toHaveBeenCalledWith(400);
    expect(after.n).toBe(before.n);
  });

  it("rejects a request missing required fields with 400", async () => {
    const handler = getHandler("/:id/credit-spreads", "post");
    const req = {
      params: { id: String(portfolioId) },
      body: { symbol: "spy", option_type: "CALL" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("folds a spread's two legs into one CREDIT_SPREAD entry, unlike the same two transactions posted independently (issue eodgooch/OpenTerminal#52)", async () => {
    // Was originally written for eodgooch/OpenTerminal#51 to guard the scope boundary the other
    // way: before eodgooch/OpenTerminal#52, GET /:id/positions didn't consult spread_id at all,
    // so posting via /credit-spreads resolved to the same two independent
    // OPTION positions as posting the same SELL leg and BUY leg
    // independently via /transactions. eodgooch/OpenTerminal#52's job (per the issue) is exactly
    // to change that: now the two paths diverge -- the unlinked legs still
    // fold to two independent OPTION positions (non-regression), while the
    // spread_id-linked legs fold to one CREDIT_SPREAD entry.
    const postHandler = getHandler("/:id/transactions", "post");
    const spreadHandler = getHandler("/:id/credit-spreads", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "controlchk",
          side: "SELL",
          quantity: 1,
          price: 5,
          executed_at: "2026-06-01T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 450,
          expiration: "2026-12-18",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "controlchk",
          side: "BUY",
          quantity: 1,
          price: 2,
          executed_at: "2026-06-01T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 460,
          expiration: "2026-12-18",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await spreadHandler(
      {
        params: { id: String(portfolioId) },
        body: { ...validSpreadBody(), symbol: "spreadchk" },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});
    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;

    const controlPositions = positions.filter((p) => p.symbol === "CONTROLCHK");
    const spreadPositions = positions.filter((p) => p.symbol === "SPREADCHK");

    // Non-regression: the unlinked (no spread_id) composite-key fold is
    // byte-identical to before eodgooch/OpenTerminal#52. It folds exactly as it did pre-eodgooch/OpenTerminal#52: a
    // SELL with no prior BUY on that strike is a no-op (qty/realizedPnl both
    // stay 0, see the composite-key loop above), so only the BUY leg
    // (strike 460) survives the qty>0||realizedPnl!==0 filter -- this is
    // itself the pre-existing single-leg behavior this ticket must not
    // change, not something introduced by spread-aware aggregation.
    expect(controlPositions).toHaveLength(1);
    expect(controlPositions.every((p) => p.instrumentType === "OPTION")).toBe(true);

    // The spread_id-linked legs now fold to one CREDIT_SPREAD entry instead.
    expect(spreadPositions).toHaveLength(1);
    expect(spreadPositions[0]).toMatchObject({
      instrumentType: "CREDIT_SPREAD",
      shortStrike: 450,
      longStrike: 460,
      quantity: 1,
    });
  });
});

describe("GET /:id/positions aggregates credit spreads (issue eodgooch/OpenTerminal#52)", () => {
  function validSpreadBody(overrides: Record<string, unknown> = {}) {
    return {
      symbol: "aggspy",
      option_type: "CALL",
      expiration: "2026-12-18",
      quantity: 2,
      executed_at: "2026-07-01T00:00:00Z",
      short_strike: 450,
      short_price: 5,
      long_strike: 460,
      long_price: 2,
      ...overrides,
    };
  }

  it("folds a fully open credit spread's two legs into one aggregated entry with net credit, max risk, and realized P&L", async () => {
    const spreadHandler = getHandler("/:id/credit-spreads", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    await spreadHandler(
      { params: { id: String(portfolioId) }, body: validSpreadBody() } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});
    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;

    const spreadPositions = positions.filter((p) => p.symbol === "AGGSPY");
    // One aggregated entry, not two independent single-leg OPTION positions.
    expect(spreadPositions).toHaveLength(1);
    const entry = spreadPositions[0];
    expect(entry.instrumentType).toBe("CREDIT_SPREAD");
    expect(entry.optionType).toBe("CALL");
    expect(entry.expiration).toBe("2026-12-18");
    expect(entry.shortStrike).toBe(450);
    expect(entry.longStrike).toBe(460);
    expect(entry.quantity).toBe(2);
    // net credit = (short_price - long_price) * 100 * quantity = (5-2)*100*2 = 600
    expect(entry.netCredit).toBeCloseTo(600, 5);
    // max risk = strike_width * 100 * quantity - net_credit = 10*100*2 - 600 = 1400
    expect(entry.maxRisk).toBeCloseTo(1400, 5);
    expect(entry.realizedPnl).toBeCloseTo(0, 5);
    expect(entry.multiplier).toBe(100);
  });

  it("combines realized P&L from a partially closed leg while the other leg stays fully open", async () => {
    const spreadHandler = getHandler("/:id/credit-spreads", "post");
    const postHandler = getHandler("/:id/transactions", "post");
    const getHandlerFn = getHandler("/:id/positions", "get");

    const spreadRes = fakeRes();
    await spreadHandler(
      {
        params: { id: String(portfolioId) },
        body: validSpreadBody({ symbol: "partspy", quantity: 2 }),
      } as unknown as Request,
      spreadRes,
      () => {}
    );
    const spreadBody = (spreadRes.json as any).mock.calls[0][0];

    // Buy back 1 of the 2 short contracts (the short leg's strike is 450) at
    // a price below the $5 credit received -- realizes a gain on that leg --
    // while the long leg (strike 460) stays fully open at 2 contracts.
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "partspy",
          side: "BUY",
          quantity: 1,
          price: 1,
          executed_at: "2026-07-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 450,
          expiration: "2026-12-18",
          spread_id: spreadBody.spread_id,
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const res = fakeRes();
    await getHandlerFn({ params: { id: String(portfolioId) } } as unknown as Request, res, () => {});
    const positions = (res.json as any).mock.calls[0][0] as Array<Record<string, unknown>>;

    const spreadPositions = positions.filter((p) => p.symbol === "PARTSPY");
    expect(spreadPositions).toHaveLength(1);
    const entry = spreadPositions[0];
    expect(entry.instrumentType).toBe("CREDIT_SPREAD");
    // Remaining paired quantity is the smaller of the two legs' open qty: 1.
    expect(entry.quantity).toBe(1);
    // Each leg's own remaining quantity is still exposed, so the divergence
    // (short down to 1, long still at 2) isn't hidden by the paired figure.
    expect(entry.shortQuantity).toBe(1);
    expect(entry.longQuantity).toBe(2);
    // Realized P&L on the closed short contract: (5 - 1) * 100 * 1 = 400.
    expect(entry.realizedPnl).toBeCloseTo(400, 5);
    // Net credit/max risk are scaled to the still-open 1 paired contract,
    // using each leg's unchanged average price: (5-2)*100*1 = 300.
    expect(entry.netCredit).toBeCloseTo(300, 5);
    expect(entry.maxRisk).toBeCloseTo(700, 5);
  });
});

describe("heldCreditSpreadPairs (issue eodgooch/OpenTerminal#90: skip-set for the bulk universe scan)", () => {
  function spreadBody(overrides: Record<string, unknown> = {}) {
    return {
      symbol: "held",
      option_type: "CALL",
      expiration: "2026-11-20",
      quantity: 1,
      executed_at: "2026-07-01T00:00:00Z",
      short_strike: 100,
      short_price: 5,
      long_strike: 110,
      long_price: 2,
      ...overrides,
    };
  }

  it("includes an open credit spread's (symbol, expiration) pair from every portfolio, not just one", async () => {
    const postPortfolio = getHandler("/", "post");
    const spreadHandler = getHandler("/:id/credit-spreads", "post");

    const secondRes = fakeRes();
    await postPortfolio(
      { body: { name: `second-${Date.now()}` } } as unknown as Request,
      secondRes,
      () => {}
    );
    const secondId = (secondRes.json as any).mock.calls[0][0].id as number;

    await spreadHandler(
      { params: { id: String(portfolioId) }, body: spreadBody({ symbol: "helda" }) } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await spreadHandler(
      {
        params: { id: String(secondId) },
        body: spreadBody({ symbol: "heldb", expiration: "2026-12-18" }),
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const pairs = heldCreditSpreadPairs(EVERY_USER);

    expect(pairs.has("HELDA:2026-11-20")).toBe(true);
    expect(pairs.has("HELDB:2026-12-18")).toBe(true);
  });

  it("does not include a plain single-leg OPTION position (only CREDIT_SPREAD positions count)", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "notaspread",
          side: "BUY",
          quantity: 1,
          price: 1,
          executed_at: "2026-07-01T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 100,
          expiration: "2026-10-16",
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const pairs = heldCreditSpreadPairs(EVERY_USER);

    expect(pairs.has("NOTASPREAD:2026-10-16")).toBe(false);
  });

  it("does not include a fully-closed credit spread (quantity 0), even though it still appears in positions for its realized P&L", async () => {
    const spreadHandlerPost = getHandler("/:id/credit-spreads", "post");
    const postHandler = getHandler("/:id/transactions", "post");

    const spreadRes = fakeRes();
    await spreadHandlerPost(
      { params: { id: String(portfolioId) }, body: spreadBody({ symbol: "closedspread" }) } as unknown as Request,
      spreadRes,
      () => {}
    );
    const created = (spreadRes.json as any).mock.calls[0][0];

    // Close the short leg (buy back strike 100) at a gain.
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "closedspread",
          side: "BUY",
          quantity: 1,
          price: 1,
          executed_at: "2026-07-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 100,
          expiration: "2026-11-20",
          spread_id: created.spread_id,
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    // Close the long leg (sell strike 110) at a loss -- net realized P&L is
    // nonzero, so the position still appears in GET /:id/positions (quantity
    // 0), per the "quantity>0||realizedPnl!==0" filter above. It must NOT be
    // in the held set: the user holds nothing here anymore.
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "closedspread",
          side: "SELL",
          quantity: 1,
          price: 1,
          executed_at: "2026-07-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 110,
          expiration: "2026-11-20",
          spread_id: created.spread_id,
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const pairs = heldCreditSpreadPairs(EVERY_USER);

    expect(pairs.has("CLOSEDSPREAD:2026-11-20")).toBe(false);
  });
});

describe("GET /:id/positions/evaluate-credit-spread (issue eodgooch/OpenTerminal#92)", () => {
  function optionRow(overrides: Partial<NasdaqOptionRow> = {}): NasdaqOptionRow {
    return {
      strike: 0,
      lastPrice: null,
      bid: null,
      ask: null,
      volume: null,
      openInterest: null,
      inTheMoney: false,
      delta: null,
      ...overrides,
    };
  }

  function fakeChain(selectedDate: string, calls: NasdaqOptionRow[]): NasdaqChain {
    return {
      symbol: "EVALSPY",
      underlyingPrice: 440,
      expirationDates: [selectedDate],
      selectedDate,
      calls,
      puts: [],
    };
  }

  async function openSpread(symbol: string, overrides: Record<string, unknown> = {}) {
    const spreadHandler = getHandler("/:id/credit-spreads", "post");
    const res = fakeRes();
    await spreadHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol,
          option_type: "CALL",
          expiration: "2026-12-29",
          quantity: 2,
          executed_at: "2026-09-01T00:00:00Z",
          short_strike: 450,
          short_price: 5,
          long_strike: 460,
          long_price: 2,
          ...overrides,
        },
      } as unknown as Request,
      res,
      () => {}
    );
    return (res.json as any).mock.calls[0][0];
  }

  beforeAll(() => {
    getOptionChainMock.mockReset();
  });

  it("400s when a required query param is missing", async () => {
    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalspy", expiration: "2026-12-29", shortStrike: "450" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("400s when shortStrike is not numeric", async () => {
    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalspy", expiration: "2026-12-29", shortStrike: "abc", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("400s when shortStrike is an empty string, rather than parsing it as 0", async () => {
    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalspy", expiration: "2026-12-29", shortStrike: "", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("404s when no credit spread position matches the symbol/expiration/strikes", async () => {
    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "nosuchspread", expiration: "2026-12-29", shortStrike: "450", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it("404s when the matched spread is fully closed (quantity <= 0)", async () => {
    const postHandler = getHandler("/:id/transactions", "post");
    const created = await openSpread("evalclosed");
    // Buy back the entire short leg and sell the entire long leg so the
    // paired remaining quantity drops to 0 (fully closed).
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "evalclosed",
          side: "BUY",
          quantity: 2,
          price: 1,
          executed_at: "2026-09-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 450,
          expiration: "2026-12-29",
          spread_id: created.spread_id,
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await postHandler(
      {
        params: { id: String(portfolioId) },
        body: {
          symbol: "evalclosed",
          side: "SELL",
          quantity: 2,
          price: 1,
          executed_at: "2026-09-02T00:00:00Z",
          instrument_type: "OPTION",
          option_type: "CALL",
          strike: 460,
          expiration: "2026-12-29",
          spread_id: created.spread_id,
        },
      } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalclosed", expiration: "2026-12-29", shortStrike: "450", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it("502s when the option chain provider returns a different expiration than requested", async () => {
    await openSpread("evalmismatch");
    getOptionChainMock.mockResolvedValueOnce(fakeChain("2026-11-20", []));

    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalmismatch", expiration: "2026-12-29", shortStrike: "450", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
  });

  it("502s when the matched leg's strike isn't listed in the chain", async () => {
    await openSpread("evalnoleg");
    getOptionChainMock.mockResolvedValueOnce(
      fakeChain("2026-12-29", [optionRow({ strike: 450, bid: 0.5, ask: 0.6, delta: 0.1 })])
    );

    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalnoleg", expiration: "2026-12-29", shortStrike: "450", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
  });

  it("returns current spread value, % of max profit captured, short-leg delta, and a CLOSE recommendation", async () => {
    await openSpread("evalclose");
    // Entry: short @5, long @2 -> netCredit = (5-2)*100*2 = 600.
    // Live: short mid 1.0, long mid 0.5 -> cost to close = (1.0-0.5)*100*2 = 100.
    // unrealizedPnl = 600-100 = 500, pct captured = 500/600 = 0.833 -> CLOSE.
    getOptionChainMock.mockResolvedValueOnce(
      fakeChain("2026-12-29", [
        optionRow({ strike: 450, bid: 0.9, ask: 1.1, delta: 0.08, inTheMoney: false }),
        optionRow({ strike: 460, bid: 0.4, ask: 0.6, delta: 0.04, inTheMoney: false }),
      ])
    );

    const handler = getHandler("/:id/positions/evaluate-credit-spread", "get");
    const req = {
      params: { id: String(portfolioId) },
      query: { symbol: "evalclose", expiration: "2026-12-29", shortStrike: "450", longStrike: "460" },
    } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(res.status).not.toHaveBeenCalledWith(404);
    expect(res.status).not.toHaveBeenCalledWith(502);
    const body = (res.json as any).mock.calls[0][0];
    expect(body.ok).toBe(true);
    expect(body.currentCostToClose).toBeCloseTo(100, 5);
    expect(body.unrealizedPnl).toBeCloseTo(500, 5);
    expect(body.pctMaxProfitCaptured).toBeCloseTo(500 / 600, 5);
    expect(body.shortLegDelta).toBeCloseTo(0.08, 5);
    expect(body.recommendation).toBe("CLOSE");

    // Called with the uppercased symbol and the requested expiration.
    expect(getOptionChainMock).toHaveBeenCalledWith("EVALCLOSE", "2026-12-29");
  });
});
