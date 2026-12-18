import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Option Expiry (ADR-0025): at the close of its expiration day, an option still open in a manual
// Portfolio leaves it through the ledger. Worthless, it is written at once and undoable, as a
// Recorded Fill is (ADR-0023); in the money, it is proposed as a Pending Action to confirm.
// The regression: the ADBE 270/280 call Credit Spread in "Main" expired at the 2026-12-18 close,
// ADBE far below 270, and still showed as an open Holdings row that evening, since nothing on the
// Positions or Holdings path handled expiration.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let settleExpiredOptions: (typeof import("./optionExpiry.js"))["settleExpiredOptions"];
let portfolioHoldings: (typeof import("./positions.js"))["portfolioHoldings"];
let holdings: (typeof import("./holdings.js"))["holdings"];
let NO_PRICES: (typeof import("./portfolioValues.js"))["NO_PRICES"];
let portfolioId: number;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "option-expiry-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  ({ settleExpiredOptions } = await import("./optionExpiry.js"));
  ({ portfolioHoldings } = await import("./positions.js"));
  ({ holdings } = await import("./holdings.js"));
  ({ NO_PRICES } = await import("./portfolioValues.js"));
  portfolioId = (db.prepare("SELECT id FROM portfolios LIMIT 1").get() as { id: number }).id;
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

type Leg = { symbol: string; side: "BUY" | "SELL"; quantity: number; price: number; optionType: "CALL" | "PUT"; strike: number; expiration: string; spreadId?: string };
function addOption(leg: Leg): void {
  db.prepare(
    `INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration, spread_id)
     VALUES (?, 1, ?, ?, ?, ?, '2026-11-06T00:00:00.000Z', 'OPTION', ?, ?, ?, ?)`
  ).run(portfolioId, leg.symbol, leg.side, leg.quantity, leg.price, leg.optionType, leg.strike, leg.expiration, leg.spreadId ?? null);
}

/** The owner's ADBE 270/280 call Credit Spread, 10 contracts, expiring 2026-12-18. */
function openAdbeSpread(): void {
  const common = { symbol: "ADBE", quantity: 10, optionType: "CALL", expiration: "2026-12-18", spreadId: "adbe-spread" } as const;
  addOption({ ...common, side: "SELL", price: 4.4048, strike: 270 });
  addOption({ ...common, side: "BUY", price: 2.9351, strike: 280 });
}

const closes = (byDay: Record<string, Record<string, number>>) => (symbol: string, day: string) => byDay[day]?.[symbol.toUpperCase()] ?? null;
const holdingKinds = () => {
  const h = portfolioHoldings(portfolioId)!;
  return holdings([{ id: portfolioId, name: "Main", ...h }], NO_PRICES).rows.map((r) => r.kind);
};
const actions = () => db.prepare("SELECT operation, status, payload FROM pending_actions ORDER BY id").all() as Array<{ operation: string; status: string; payload: string }>;
const spreadPosition = () => portfolioHoldings(portfolioId)!.positions.find((p) => p.instrumentType === "CREDIT_SPREAD")!;

describe("Option Expiry", () => {
  it("takes a Credit Spread that expired worthless out of Holdings at once (the ADBE regression)", () => {
    openAdbeSpread();
    expect(holdingKinds()).toContain("credit_spread");

    const result = settleExpiredOptions(portfolioId, "2026-12-18", closes({ "2026-12-18": { ADBE: 202.45 } }));

    expect(result).toMatchObject({ recorded: [expect.any(Number)], proposed: [] });
    expect(holdingKinds()).not.toContain("credit_spread");
    expect(spreadPosition().quantity).toBe(0);
    expect(spreadPosition().realizedPnl).toBeCloseTo((4.4048 - 2.9351) * 100 * 10);
    expect(actions()).toMatchObject([{ operation: "CLOSE_SPREAD", status: "applied" }]);
    const close = db.prepare("SELECT quantity, price, executed_at, source FROM spread_closes").get() as Record<string, unknown>;
    // At the expiration day's 16:00 ET close.
    expect(close).toEqual({ quantity: 10, price: 0, executed_at: "2026-12-18T21:00:00.000Z", source: "ai" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type = 'pending_action' AND summary LIKE '%expired%'").get()).toEqual({ n: 1 });
  });

  it("records nothing twice, and nothing again once the user undid it", () => {
    openAdbeSpread();
    const prices = closes({ "2026-12-18": { ADBE: 202.45 } });
    settleExpiredOptions(portfolioId, "2026-12-18", prices);
    expect(settleExpiredOptions(portfolioId, "2026-12-21", prices)).toEqual({ recorded: [], proposed: [] });

    // Undone the way the Pending Actions panel undoes a Recorded Fill.
    db.prepare("DELETE FROM spread_closes").run();
    db.prepare("UPDATE pending_actions SET status = 'undone'").run();
    expect(settleExpiredOptions(portfolioId, "2026-12-21", prices)).toEqual({ recorded: [], proposed: [] });
    expect(spreadPosition().quantity).toBe(10);
  });

  it("does nothing before the expiration day's close is known", () => {
    openAdbeSpread();
    expect(settleExpiredOptions(portfolioId, "2026-12-17", closes({ "2026-12-17": { ADBE: 202.45 } }))).toEqual({ recorded: [], proposed: [] });
    // Its expiration day, with no close for ADBE yet: never a made-up outcome.
    expect(settleExpiredOptions(portfolioId, "2026-12-18", closes({}))).toEqual({ recorded: [], proposed: [] });
    expect(actions()).toEqual([]);
    expect(holdingKinds()).toContain("credit_spread");
  });

  it("proposes closing a Credit Spread that expired in the money at its intrinsic net debit, capped at the width", () => {
    openAdbeSpread();
    settleExpiredOptions(portfolioId, "2026-12-18", closes({ "2026-12-18": { ADBE: 275 } }));
    expect(actions()).toMatchObject([{ operation: "CLOSE_SPREAD", status: "pending" }]);
    expect(JSON.parse(actions()[0].payload)).toMatchObject({ spread_id: "adbe-spread", quantity: 10, price: 5, short_strike: 270, long_strike: 280 });
    // Not written: it stays held until the user confirms what the broker did.
    expect(holdingKinds()).toContain("credit_spread");
    // And is proposed once.
    expect(settleExpiredOptions(portfolioId, "2026-12-21", closes({ "2026-12-18": { ADBE: 275 } }))).toEqual({ recorded: [], proposed: [] });

    db.prepare("DELETE FROM pending_actions").run();
    settleExpiredOptions(portfolioId, "2026-12-18", closes({ "2026-12-18": { ADBE: 300 } }));
    expect(JSON.parse(actions()[0].payload)).toMatchObject({ price: 10 });
  });

  it("closes a lone long option that expired worthless with a SELL at 0, and proposes one in the money at intrinsic", () => {
    addOption({ symbol: "SPY", side: "BUY", quantity: 2, price: 3.1, optionType: "PUT", strike: 600, expiration: "2026-12-18" });
    addOption({ symbol: "QQQ", side: "BUY", quantity: 1, price: 2, optionType: "CALL", strike: 500, expiration: "2026-12-18" });

    const result = settleExpiredOptions(portfolioId, "2026-12-18", closes({ "2026-12-18": { SPY: 650, QQQ: 512.5 } }));

    expect(result).toMatchObject({ recorded: [expect.any(Number)], proposed: [expect.any(Number)] });
    const spy = db.prepare("SELECT side, quantity, price, source FROM transactions WHERE symbol = 'SPY' AND side = 'SELL'").get();
    expect(spy).toEqual({ side: "SELL", quantity: 2, price: 0, source: "ai" });
    const qqq = actions().find((a) => a.status === "pending")!;
    expect(qqq.operation).toBe("ADD");
    expect(JSON.parse(qqq.payload)).toMatchObject({ symbol: "QQQ", side: "SELL", quantity: 1, price: 12.5, option_type: "CALL", strike: 500 });
    const open = portfolioHoldings(portfolioId)!.positions.filter((p) => p.quantity !== 0).map((p) => p.symbol);
    expect(open).toEqual(["QQQ"]);
  });

  it("catches up an expiration whose close passed while the server was down, at that day's close", () => {
    openAdbeSpread();
    settleExpiredOptions(portfolioId, "2026-12-21", closes({ "2026-12-18": { ADBE: 202.45 }, "2026-12-21": { ADBE: 290 } }));
    expect(actions()).toMatchObject([{ operation: "CLOSE_SPREAD", status: "applied" }]);
  });

  it("leaves a Linked Portfolio alone: its Positions are its Broker's", () => {
    openAdbeSpread();
    db.prepare("INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, positions, user_id) VALUES (?, 'fake', 'A1', 'A1', '[]', 1)").run(portfolioId);
    try {
      expect(settleExpiredOptions(portfolioId, "2026-12-18", closes({ "2026-12-18": { ADBE: 202.45 } }))).toEqual({ recorded: [], proposed: [] });
    } finally {
      db.prepare("DELETE FROM portfolio_links").run();
    }
  });
});
