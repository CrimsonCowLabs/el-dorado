import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SingleLegPosition } from "../positions.js";
import { fidelityCsv, IRA, IRA_ROWS, type FidelityRow } from "./fidelityFixture.js";

// The Positions Import service (ADR-0024, #103, #111) called directly, without HTTP, on a
// throwaway terminal.db: preview, apply and undo, the last known price a holding the file no
// longer lists is sold at, and a short it can't reconcile.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let service: ReturnType<(typeof import("./service.js"))["openPositionsImportService"]>;
let positions: typeof import("../positions.js");
let createPortfolio: (typeof import("../portfolios.js"))["createPortfolio"];
let valuations: ReturnType<(typeof import("../dailyValuationStore.js"))["openDailyValuationStore"]>;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-positions-import-service-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { openPositionsImportService } = await import("./service.js");
  const { openPositionsImportStore } = await import("./store.js");
  const { openDailyValuationStore } = await import("../dailyValuationStore.js");
  valuations = openDailyValuationStore(db);
  service = openPositionsImportService({ db, store: openPositionsImportStore(db), valuations });
  positions = await import("../positions.js");
  ({ createPortfolio } = await import("../portfolios.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  db.prepare("DELETE FROM positions_imports").run();
  db.prepare("DELETE FROM daily_valuations").run();
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolios").run();
});

const USER = 1;
const FIRST = fidelityCsv(IRA_ROWS, "Dec-15-2026 12:49 p.m ET");
const iraRow = (symbol: string) => IRA_ROWS.find((r) => r.symbol === symbol) as FidelityRow;

/** A Transaction of a stock in the Portfolio: hand-entered, or a Broker's fill a once-Linked Portfolio kept when unlinked. */
function transaction(portfolioId: number, symbol: string, side: "BUY" | "SELL", quantity: number, price: number, source: "manual" | "broker" = "manual") {
  db.prepare(
    "INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, instrument_type, source) VALUES (?, ?, ?, ?, ?, ?, '2026-12-01T15:00:00Z', 'EQUITY', ?)"
  ).run(portfolioId, USER, symbol, side, quantity, price, source);
}

/** What a Portfolio holds, by symbol, as the Positions module answers it: open Positions only. */
const held = (portfolioId: number) =>
  Object.fromEntries(
    (positions.portfolioHoldings(portfolioId)?.positions ?? [])
      .filter((p): p is SingleLegPosition => p.instrumentType === "EQUITY" && p.quantity !== 0)
      .map((p) => [p.symbol, { quantity: p.quantity, totalCost: Math.round(p.quantity * p.avgCost * 100) / 100 }])
  );

const cashOf = (portfolioId: number) => positions.portfolioCashAndLink(portfolioId)?.cash;

describe("preview, apply and undo", () => {
  it("previews a new Portfolio without writing, applies it at once, and undo takes back what it wrote", () => {
    const shown = service.preview(USER, FIRST);
    expect(shown.accounts[0]).toMatchObject({ target: { kind: "create", name: "Fidelity Rollover IRA", accountType: "traditional_ira" }, refused: null, problem: null });
    expect(db.prepare("SELECT COUNT(*) AS n FROM portfolios").get()).toEqual({ n: 0 });

    const result = service.apply(USER, FIRST);
    if (!result.ok) throw new Error(result.error);
    const [{ portfolioId, importId }] = result.applied;
    expect(held(portfolioId)).toEqual({
      QZXA: { quantity: 40, totalCost: 4000 },
      QZFUX: { quantity: 123.456, totalCost: 4938.24 },
      QZBB: { quantity: 12.5, totalCost: 950 },
    });
    expect(cashOf(portfolioId)).toBe(1520.33);
    expect(service.portfolioImportInfo({ id: portfolioId, broker_account_number: IRA.account })).toEqual({ account: "…0017", latest: { id: importId, fileDate: "2026-12-15" } });

    expect(service.undo(USER, importId)).toEqual({ ok: true, portfolioId, removed: 3 });
    expect(held(portfolioId)).toEqual({});
    expect(cashOf(portfolioId)).toBe(0);
    // Its only import undone, the Portfolio is kept but its account is matched afresh.
    expect(service.preview(USER, FIRST).accounts[0].target.kind).toBe("create");
  });

  it("into a Portfolio the owner picked: undo puts back the Cash Balance it replaced, and when that was set", () => {
    const ira = createPortfolio(USER, { name: "My IRA", accountType: "traditional_ira" });
    db.prepare("UPDATE portfolios SET cash_balance = 500, cash_updated_at = '2026-12-01T10:00:00.000Z' WHERE id = ?").run(ira);
    const result = service.apply(USER, FIRST, { [IRA.account]: { portfolioId: ira } });
    if (!result.ok) throw new Error(result.error);
    expect(cashOf(ira)).toBe(1520.33);
    expect(service.undo(USER, result.applied[0].importId)).toMatchObject({ ok: true, portfolioId: ira });
    expect(positions.portfolioCashAndLink(ira)).toMatchObject({ cash: 500, cashAsOf: "2026-12-01T10:00:00.000Z" });
  });

  it("undo leaves a Cash Balance the owner set after the import", async () => {
    const { setCashBalance } = await import("../cashBalance.js");
    const result = service.apply(USER, FIRST);
    if (!result.ok) throw new Error(result.error);
    const [{ portfolioId, importId }] = result.applied;
    setCashBalance(portfolioId, 777, "2026-12-16T15:00:00.000Z");
    expect(service.undo(USER, importId)).toMatchObject({ ok: true });
    expect(positions.portfolioCashAndLink(portfolioId)).toMatchObject({ cash: 777, cashAsOf: "2026-12-16T15:00:00.000Z" });
  });

  it("refuses to undo another User's import, or one already undone", () => {
    const result = service.apply(USER, FIRST);
    if (!result.ok) throw new Error(result.error);
    const { importId } = result.applied[0];
    expect(service.undo(2, importId)).toMatchObject({ ok: false, status: 404 });
    service.undo(USER, importId);
    expect(service.undo(USER, importId)).toMatchObject({ ok: false, status: 409 });
  });
});

describe("a holding the file no longer lists", () => {
  /** A Daily Valuation of the Portfolio on `date` holding 5 QZOLD at `price`. */
  const valued = (portfolioId: number, date: string, price: number) =>
    valuations.save({
      portfolioId,
      date,
      value: 5 * price,
      cash: 0,
      kind: "live",
      cashApproximate: false,
      incomplete: false,
      positions: [{ symbol: "QZOLD", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 5, price, value: 5 * price, stale: false, spread: null }],
    });

  it("is sold at its last known price on the file's day: its Daily Valuation that day, not a later one's", () => {
    const ira = createPortfolio(USER, { name: "My IRA", accountType: "traditional_ira" });
    transaction(ira, "QZOLD", "BUY", 5, 10);
    valued(ira, "2026-12-14", 11);
    valued(ira, "2026-12-15", 12);
    valued(ira, "2026-12-16", 99);
    const shown = service.preview(USER, FIRST, { [IRA.account]: { portfolioId: ira } });
    expect(shown.accounts[0].plan?.changes.find((c) => c.symbol === "QZOLD")).toMatchObject({ kind: "closed", side: "SELL", quantity: 5, price: 12 });
  });

  it("is sold at its price in the Portfolio's latest import on or before the file's day first", () => {
    const first = service.apply(USER, FIRST);
    if (!first.ok) throw new Error(first.error);
    const { portfolioId } = first.applied[0];
    valued(portfolioId, "2026-12-16", 99);
    const second = fidelityCsv([iraRow("CORE**"), iraRow("QZXA"), iraRow("QZFUX")], "Dec-16-2026 9:30 a.m ET");
    const shown = service.preview(USER, second);
    expect(shown.accounts[0].plan?.changes).toEqual([{ kind: "closed", symbol: "QZBB", side: "SELL", quantity: 12.5, price: 80, from: 12.5, to: 0 }]);
  });
});

describe("a short in the Portfolio", () => {
  it("refuses the account, naming the short, rather than ignore it; apply leaves it as it was", () => {
    const ira = createPortfolio(USER, { name: "My IRA", accountType: "traditional_ira" });
    // A short sold through its Broker while it was a Linked Portfolio, kept when it was unlinked.
    transaction(ira, "QZSHRT", "SELL", 7, 20, "broker");
    const choices = { [IRA.account]: { portfolioId: ira } };
    const shown = service.preview(USER, FIRST, choices);
    expect(shown.accounts[0]).toMatchObject({ refused: expect.stringMatching(/short.*QZSHRT/), plan: null, problem: null });

    const result = service.apply(USER, FIRST, choices);
    expect(result).toMatchObject({ ok: true, applied: [] });
    expect(held(ira)).toEqual({ QZSHRT: { quantity: -7, totalCost: -140 } });
    expect(cashOf(ira)).toBe(0);
  });
});
