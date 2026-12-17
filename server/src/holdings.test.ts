import { describe, expect, it } from "vitest";
import type { CreditSpreadPosition, SingleLegPosition } from "./routes/portfolio.js";
import { holdings, type HoldingsPortfolio } from "./holdings.js";
import { NO_PRICES, type Prices } from "./portfolioValues.js";

// Holdings (#104): every Position across the Portfolios given, a stock or fund held in several
// Portfolios merged into one row, options and Credit Spreads one row each, and one cash row.
const stock = (symbol: string, quantity: number, avgCost: number, over: Partial<SingleLegPosition> = {}): SingleLegPosition => ({
  symbol,
  instrumentType: "EQUITY",
  optionType: null,
  strike: null,
  expiration: null,
  quantity,
  avgCost,
  realizedPnl: 0,
  multiplier: 1,
  ...over,
});
const put = (symbol: string, strike: number, quantity: number, avgCost: number): SingleLegPosition =>
  stock(symbol, quantity, avgCost, { instrumentType: "OPTION", optionType: "PUT", strike, expiration: "2027-01-15", multiplier: 100 });
const spread: CreditSpreadPosition = {
  spreadId: "spread-1",
  symbol: "SPY",
  instrumentType: "CREDIT_SPREAD",
  optionType: "PUT",
  expiration: "2027-01-15",
  shortStrike: 500,
  longStrike: 495,
  quantity: 1,
  shortQuantity: 1,
  longQuantity: 1,
  netCredit: 150,
  maxRisk: 350,
  realizedPnl: 0,
  multiplier: 100,
};
const portfolio = (id: number, name: string, over: Partial<HoldingsPortfolio> = {}): HoldingsPortfolio => ({
  id,
  name,
  linked: false,
  positions: [],
  cash: 0,
  cashAsOf: null,
  ...over,
});
const prices: Prices = {
  equity: (s) => ({ VTI: 300, AAPL: 200 } as Record<string, number>)[s] ?? null,
  option: (_s, _e, type, strike) => (type === "PUT" ? ({ 90: 5, 500: 2, 495: 1 } as Record<number, number>)[strike] ?? null : null),
};

describe("holdings", () => {
  it("merges a stock held in two Portfolios into one row, cost-weighted, opening to each Portfolio's share", () => {
    const taxable = portfolio(1, "Brokerage", { positions: [stock("VTI", 10, 200)] });
    const ira = portfolio(2, "Rollover IRA", { positions: [stock("VTI", 30, 240)] });
    const { rows, total } = holdings([taxable, ira], prices);
    expect(total).toBe(12000);
    expect(rows.map((r) => r.kind)).toEqual(["stock", "cash"]);
    expect(rows[0]).toMatchObject({
      kind: "stock",
      symbol: "VTI",
      quantity: 40,
      value: 12000,
      cost: 2000 + 7200,
      avgCost: 230,
      gain: 2800,
      share: 1,
      priced: "live",
    });
    expect(rows[0].kind === "stock" && rows[0].lines).toEqual([
      { portfolioId: 2, portfolioName: "Rollover IRA", quantity: 30, value: 9000, cost: 7200, gain: 1800, gainPct: 0.25, priced: "live" },
      { portfolioId: 1, portfolioName: "Brokerage", quantity: 10, value: 3000, cost: 2000, gain: 1000, gainPct: 0.5, priced: "live" },
    ]);
    expect(rows[0].kind === "stock" && rows[0].gainPct).toBeCloseTo(2800 / 9200);
  });

  it("keeps each option and Credit Spread its own row, labelled with its Portfolio, never merged into its underlying", () => {
    const a = portfolio(1, "Brokerage", { positions: [stock("SPY", 1, 400, { markPrice: 410 }), put("SPY", 90, 2, 3), spread] });
    const b = portfolio(2, "IRA", { positions: [put("SPY", 90, 1, 4)] });
    const { rows } = holdings([a, b], prices);
    // Sorted by value, the (empty) cash row among them.
    expect(rows.map((r) => [r.kind, r.kind === "stock" || r.kind === "cash" ? null : r.portfolioName, r.value])).toEqual([
      ["option", "Brokerage", 1000],
      ["option", "IRA", 500],
      ["stock", null, 410],
      ["cash", null, 0],
      ["credit_spread", "Brokerage", -100],
    ]);
    expect(rows[0]).toMatchObject({ kind: "option", symbol: "SPY", optionType: "PUT", strike: 90, expiration: "2027-01-15", quantity: 2, cost: 600, gain: 400, priced: "live" });
    expect(rows[2]).toMatchObject({ kind: "stock", priced: "mark" });
    // Closing the spread costs $100 against $150 of credit received.
    expect(rows[4]).toMatchObject({ kind: "credit_spread", shortStrike: 500, longStrike: 495, quantity: 1, cost: -150, gain: 50, priced: "live" });
  });

  it("marks a value priced by a fallback: a Broker mark, or average cost (a spread's credit) when nothing prices it", () => {
    const a = portfolio(1, "Brokerage", { positions: [stock("MSFT", 2, 300, { markPrice: 310 }), stock("XYZ", 5, 10), spread] });
    const b = portfolio(2, "IRA", { positions: [stock("MSFT", 1, 290)] });
    const { rows } = holdings([a, b], NO_PRICES);
    const msft = rows.find((r) => r.kind === "stock" && r.symbol === "MSFT");
    // The row is as unsure as its least sure line.
    expect(msft).toMatchObject({ value: 620 + 290, priced: "cost" });
    expect(msft?.kind === "stock" && msft.lines.map((l) => l.priced)).toEqual(["mark", "cost"]);
    expect(rows.find((r) => r.kind === "stock" && r.symbol === "XYZ")).toMatchObject({ value: 50, priced: "cost", gain: 0 });
    expect(rows.find((r) => r.kind === "credit_spread")).toMatchObject({ value: -150, priced: "cost", gain: 0 });
  });

  it("has one cash row, the sum of every Portfolio's cash, opening to each one's", () => {
    const a = portfolio(1, "Brokerage", { positions: [stock("AAPL", 10, 150)], cash: 500, cashAsOf: "2026-12-01T00:00:00.000Z" });
    const b = portfolio(2, "Broker", { linked: true, cash: 1500, cashAsOf: "2026-12-15T00:00:00.000Z" });
    const c = portfolio(3, "Empty");
    const { rows, total } = holdings([a, b, c], prices);
    expect(total).toBe(2000 + 2000);
    const cash = rows.find((r) => r.kind === "cash");
    expect(cash).toEqual({
      kind: "cash",
      key: "cash",
      value: 2000,
      share: 0.5,
      lines: [
        { portfolioId: 2, portfolioName: "Broker", linked: true, cash: 1500, asOf: "2026-12-15T00:00:00.000Z" },
        { portfolioId: 1, portfolioName: "Brokerage", linked: false, cash: 500, asOf: "2026-12-01T00:00:00.000Z" },
        { portfolioId: 3, portfolioName: "Empty", linked: false, cash: 0, asOf: null },
      ],
    });
    expect(rows[0]).toMatchObject({ kind: "stock", symbol: "AAPL", share: 0.5 });
  });

  it("never nets a long in one Portfolio against a short in another: they are a long row and a short row", () => {
    const a = portfolio(1, "Broker A", { positions: [stock("XYZ", 10, 50)] });
    const b = portfolio(2, "Broker B", { positions: [stock("XYZ", -5, 60)] });
    const isStock = (r: { kind: string }) => r.kind === "stock";
    const prices: Prices = { equity: (s) => (s === "XYZ" ? 40 : null), option: () => null };
    const { rows, total } = holdings([a, b], prices);
    const stocks = rows.filter(isStock);
    expect(stocks).toHaveLength(2);
    const long = stocks.find((r) => r.kind === "stock" && r.direction === "long");
    const short = stocks.find((r) => r.kind === "stock" && r.direction === "short");
    expect(long).toMatchObject({ key: "stock:XYZ", symbol: "XYZ", quantity: 10, value: 400, cost: 500, avgCost: 50, gain: -100, gainPct: -0.2 });
    // A short of 5 sold at 60, now 40: it owes 200 to close, opened for 300, so it has made 100.
    expect(short).toMatchObject({ key: "stock:XYZ:short", symbol: "XYZ", quantity: -5, value: -200, cost: -300, avgCost: 60, gain: 100 });
    expect(short?.kind === "stock" && short.gainPct).toBeCloseTo(100 / 300);
    expect(short?.kind === "stock" && short.lines.map((l) => [l.portfolioName, l.quantity])).toEqual([["Broker B", -5]]);
    // The total is still what the Portfolios are worth, and the shares say each row's part of it.
    expect(total).toBe(200);
    expect(long?.share).toBe(2);
    expect(short?.share).toBe(-1);
  });

  it("merges the shorts of a symbol across Portfolios into one short row, apart from its longs", () => {
    const a = portfolio(1, "Broker A", { positions: [stock("XYZ", -5, 60), stock("VTI", 1, 300)] });
    const b = portfolio(2, "Broker B", { positions: [stock("XYZ", -15, 40)] });
    const c = portfolio(3, "Broker C", { positions: [stock("XYZ", 2, 30)] });
    const prices: Prices = { equity: (s) => ({ XYZ: 50, VTI: 300 } as Record<string, number>)[s] ?? null, option: () => null };
    const { rows, total } = holdings([a, b, c], prices);
    const shorts = rows.filter((r) => r.kind === "stock" && r.direction === "short");
    expect(shorts).toHaveLength(1);
    expect(shorts[0]).toMatchObject({ key: "stock:XYZ:short", quantity: -20, value: -1000, cost: -900, avgCost: 45, gain: -100 });
    expect(shorts[0].kind === "stock" && shorts[0].lines.map((l) => [l.portfolioName, l.quantity])).toEqual([
      ["Broker A", -5],
      ["Broker B", -15],
    ]);
    expect(rows.find((r) => r.key === "stock:XYZ")).toMatchObject({ direction: "long", quantity: 2, value: 100 });
    expect(total).toBe(300 + 100 - 1000);
  });

  it("lists no row for a closed Position (quantity 0), kept only for its realized gain or loss (#105)", () => {
    const closedSpread: CreditSpreadPosition = { ...spread, quantity: 0, shortQuantity: 0, longQuantity: 0, realizedPnl: 80 };
    const a = portfolio(1, "Brokerage", {
      positions: [stock("VTI", 10, 200), stock("AAPL", 0, 150, { realizedPnl: 500 }), put("SPY", 90, 0, 3), closedSpread],
    });
    const b = portfolio(2, "IRA", { positions: [stock("VTI", 0, 240, { realizedPnl: -20 })] });
    const { rows, total } = holdings([a, b], prices);
    expect(rows.map((r) => r.key)).toEqual(["stock:VTI", "cash"]);
    expect(rows[0].kind === "stock" && rows[0].lines.map((l) => l.portfolioName)).toEqual(["Brokerage"]);
    expect(total).toBe(3000);
  });

  it("totals to the sum of the Portfolios' values, sorted by value, and has no rows and no share when empty", () => {
    expect(holdings([], prices)).toEqual({ total: 0, rows: [] });
    const { rows } = holdings([portfolio(1, "Empty")], prices);
    expect(rows).toEqual([{ kind: "cash", key: "cash", value: 0, share: null, lines: [{ portfolioId: 1, portfolioName: "Empty", linked: false, cash: 0, asOf: null }] }]);
  });
});
