import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { TxRow } from "../routes/portfolio.js";
import { fidelityCsv, IRA, IRA_ROWS, type FidelityRow } from "./fidelityFixture.js";
import { parsePositionsFile } from "./parsers.js";
import { reconcileAccount, type Held } from "./reconcile.js";

// routes/portfolio.ts (for foldPositions, the ledger's own fold) opens terminal.db on import, so it
// gets a throwaway data directory.
vi.mock("../routes/market.js", () => ({ getQuotesBySymbol: vi.fn(), getOptionChain: vi.fn() }));
const dataDir = mkdtempSync(join(tmpdir(), "eldorado-reconcile-test-"));
process.env.DATA_DIR = dataDir;
const { foldPositions } = await import("../routes/portfolio.js");
afterAll(() => {
  delete process.env.DATA_DIR;
  rmSync(dataDir, { recursive: true, force: true });
});

// Reconciling one account (ADR-0024, #103): the adjusting Transactions that bring a manual
// Portfolio's Positions to the file's quantity and total cost basis, its new Cash Balance, and the
// rows skipped. Pure: the Positions held and the prices known come in as arguments.
const rowsOf = (rows: FidelityRow[]) => parsePositionsFile(fidelityCsv(rows)).accounts[0].rows;
const none = () => null;

/** Folds the plan's Transactions onto `held` the way the ledger does, for the Positions they add up to. */
function after(held: Held[], plan: ReturnType<typeof reconcileAccount>) {
  const tx = (symbol: string, side: "BUY" | "SELL", quantity: number, price: number, at: string): TxRow => ({
    symbol,
    side,
    source: "manual",
    quantity,
    price,
    instrument_type: "EQUITY",
    option_type: null,
    strike: null,
    expiration: null,
    spread_id: null,
    executed_at: at,
  });
  const txs = [
    ...held.map((h) => tx(h.symbol, "BUY", h.quantity, h.totalCost / h.quantity, "2026-01-01")),
    ...plan.changes.map((c) => tx(c.symbol, c.side, c.quantity, c.price, "2026-12-15")),
  ];
  return Object.fromEntries(foldPositions(txs).filter((p) => p.quantity > 0).map((p) => [p.symbol, { quantity: p.quantity, totalCost: p.quantity * (p as { avgCost: number }).avgCost }]));
}

describe("reconcileAccount into an empty Portfolio", () => {
  const plan = reconcileAccount({ rows: rowsOf(IRA_ROWS), held: [], cash: 0, lastKnownPrice: none });

  it("buys each new holding's quantity at its average cost basis", () => {
    expect(plan.changes).toEqual([
      { kind: "added", symbol: "QZXA", side: "BUY", quantity: 40, price: 100, from: 0, to: 40 },
      { kind: "added", symbol: "QZFUX", side: "BUY", quantity: 123.456, price: 40, from: 0, to: 123.456 },
      { kind: "added", symbol: "QZBB", side: "BUY", quantity: 12.5, price: 76, from: 0, to: 12.5 },
    ]);
  });

  it("sets the Cash Balance from the sweep row", () => {
    expect(plan.cash).toEqual({ from: 0, to: 1520.33 });
  });

  it("skips the row with no price and the option, saying why", () => {
    expect(plan.skipped).toEqual([
      { symbol: "99999Z123", description: "DEFUNCT HOLDINGS INC", reason: "no price (delisted or not traded)" },
      { symbol: "-QZXA270115C150", description: "QZXA JAN 15 2027 $150 CALL", reason: "an option: options aren't imported yet" },
    ]);
  });

  it("leaves each Position at the file's quantity and total cost basis", () => {
    const positions = after([], plan);
    expect(positions.QZXA).toEqual({ quantity: 40, totalCost: 4000 });
    expect(positions.QZFUX.quantity).toBeCloseTo(123.456, 9);
    expect(positions.QZFUX.totalCost).toBeCloseTo(4938.24, 6);
    expect(positions.QZBB).toEqual({ quantity: 12.5, totalCost: 950 });
  });
});

describe("reconcileAccount into a Portfolio that holds some of it", () => {
  const held: Held[] = [
    { symbol: "QZXA", quantity: 30, totalCost: 2700 },
    { symbol: "QZFUX", quantity: 150, totalCost: 6000 },
    { symbol: "QZBB", quantity: 12.5, totalCost: 900 },
    { symbol: "QZGONE", quantity: 5, totalCost: 250 },
  ];
  const plan = reconcileAccount({ rows: rowsOf(IRA_ROWS), held, cash: 1520.33, lastKnownPrice: (s) => (s === "QZGONE" ? 61.5 : null) });

  it("buys more shares priced so the total cost basis is the file's", () => {
    // 4000 - 2700 = 1300 for 10 more shares.
    expect(plan.changes.find((c) => c.symbol === "QZXA")).toEqual({ kind: "increased", symbol: "QZXA", side: "BUY", quantity: 10, price: 130, from: 30, to: 40 });
  });

  it("sells fewer shares at the file's last price", () => {
    expect(plan.changes.find((c) => c.symbol === "QZFUX")).toMatchObject({ kind: "decreased", side: "SELL", price: 45.1, from: 150, to: 123.456 });
    expect(plan.changes.find((c) => c.symbol === "QZFUX")?.quantity).toBeCloseTo(26.544, 9);
  });

  it("sells all of a holding the file no longer lists, at its last known price", () => {
    expect(plan.changes.find((c) => c.symbol === "QZGONE")).toEqual({ kind: "closed", symbol: "QZGONE", side: "SELL", quantity: 5, price: 61.5, from: 5, to: 0 });
  });

  it("writes nothing for the same quantity at a different cost basis, or for the same cash", () => {
    expect(plan.changes.some((c) => c.symbol === "QZBB")).toBe(false);
    expect(plan.cash).toBeNull();
  });

  it("leaves bought-into Positions at the file's quantity and total cost basis", () => {
    const positions = after(held, plan);
    expect(positions.QZXA).toEqual({ quantity: 40, totalCost: 4000 });
    expect(positions.QZFUX.quantity).toBeCloseTo(123.456, 9);
    expect(positions.QZGONE).toBeUndefined();
  });

  it("closes a holding with no known price at its average cost", () => {
    const plain = reconcileAccount({ rows: rowsOf(IRA_ROWS), held, cash: 0, lastKnownPrice: none });
    expect(plain.changes.find((c) => c.symbol === "QZGONE")?.price).toBe(50);
  });

  it("never closes a holding the file lists but skips", () => {
    const delisted = reconcileAccount({ rows: rowsOf(IRA_ROWS), held: [{ symbol: "99999Z123", quantity: 100, totalCost: 10 }], cash: 0, lastKnownPrice: none });
    expect(delisted.changes.some((c) => c.symbol === "99999Z123")).toBe(false);
  });
});

describe("reconcileAccount with the same file again", () => {
  it("has no changes", () => {
    const held: Held[] = [
      { symbol: "QZXA", quantity: 40, totalCost: 4000 },
      { symbol: "QZFUX", quantity: 123.456, totalCost: 4938.24 },
      { symbol: "QZBB", quantity: 12.5, totalCost: 950 },
    ];
    const plan = reconcileAccount({ rows: rowsOf(IRA_ROWS), held, cash: 1520.33, lastKnownPrice: none });
    expect(plan.changes).toEqual([]);
    expect(plan.cash).toBeNull();
  });
});

describe("reconcileAccount's other rows", () => {
  it("adds up a symbol listed twice (Fidelity's Cash and Margin rows)", () => {
    const rows = rowsOf([
      { ...IRA, symbol: "QZXA", description: "QUARTZ EXAMPLE CORP", quantity: "4", lastPrice: "$125.50", costBasisTotal: "$400.00", averageCostBasis: "$100.00" },
      { ...IRA, symbol: "QZXA", description: "QUARTZ EXAMPLE CORP", quantity: "6", lastPrice: "$125.50", costBasisTotal: "$660.00", averageCostBasis: "$110.00", type: "Margin" },
    ]);
    expect(reconcileAccount({ rows, held: [], cash: 0, lastKnownPrice: none }).changes).toEqual([
      { kind: "added", symbol: "QZXA", side: "BUY", quantity: 10, price: 106, from: 0, to: 10 },
    ]);
  });

  it("leaves the Cash Balance alone for a file with no cash row", () => {
    expect(reconcileAccount({ rows: rowsOf(IRA_ROWS.slice(1, 2)), held: [], cash: 42, lastKnownPrice: none }).cash).toBeNull();
  });
});
