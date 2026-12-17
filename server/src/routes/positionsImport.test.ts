import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fidelityCsv, INDIVIDUAL, INDIVIDUAL_ROWS, IRA, IRA_ROWS, type FidelityRow } from "../positionsImport/fidelityFixture.js";

// A Positions Import end to end (ADR-0024, #103): preview, apply and undo of a synthetic Fidelity
// Portfolio Positions CSV, through the real routes on a throwaway terminal.db, with the market
// mocked so values are fixed. Same tmp-DB, real-express pattern as cashBalance.test.ts.
const { getQuotesBySymbolMock } = vi.hoisted(() => ({ getQuotesBySymbolMock: vi.fn() }));
vi.mock("./market.js", () => ({
  getQuotesBySymbol: getQuotesBySymbolMock,
  getOptionChain: vi.fn(async () => {
    throw new Error("no chains in this test");
  }),
}));

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let service: import("../positionsImport/service.js").PositionsImportService;
let baseUrl: string;
let close: () => void;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-positions-import-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  service = (await import("../positionsImport/live.js")).livePositionsImport();
  const { portfolioRouter } = await import("./portfolio.js");
  const { positionsImportRouter } = await import("./positionsImport.js");
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use((await import("../auth.js")).actAs());
  app.use("/api/portfolios/positions-import", positionsImportRouter);
  app.use("/api/portfolios", portfolioRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const PRICES: Record<string, number> = { QZXA: 125.5, QZFUX: 45.1, QZBB: 80, QZKEEP: 10 };
beforeEach(() => {
  getQuotesBySymbolMock.mockReset();
  getQuotesBySymbolMock.mockImplementation(async (symbols: string[]) => new Map(symbols.map((s) => [s, { symbol: s, price: PRICES[s] ?? null }])));
  db.prepare("DELETE FROM positions_imports").run();
  db.prepare("DELETE FROM portfolio_links").run();
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolios").run();
});

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function manual(name: string, accountType = "taxable"): Promise<number> {
  const res = await call("POST", "/api/portfolios", { name, accountType });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

const preview = (text: string, choices?: unknown) => call("POST", "/api/portfolios/positions-import/preview", { text, choices });
const apply = (text: string, choices?: unknown) => call("POST", "/api/portfolios/positions-import/apply", { text, choices });
const listed = async () => (await call("GET", "/api/portfolios")).body as Array<{ id: number; name: string; accountType: string; cashBalance: number; positionsImport: any }>;
const positions = async (id: number) =>
  Object.fromEntries(
    ((await call("GET", `/api/portfolios/${id}/positions`)).body as Array<{ symbol: string; quantity: number; avgCost: number }>)
      .filter((p) => p.quantity > 0)
      .map((p) => [p.symbol, { quantity: p.quantity, totalCost: Math.round(p.quantity * p.avgCost * 100) / 100 }])
  );
const transactions = async (id: number) => (await call("GET", `/api/portfolios/${id}/transactions`)).body as Array<{ symbol: string; side: string; quantity: number; price: number; executed_at: string }>;

const FIRST = fidelityCsv(IRA_ROWS, "Dec-15-2026 12:49 p.m ET");
const iraRow = (symbol: string) => IRA_ROWS.find((r) => r.symbol === symbol) as FidelityRow;
/** A day later: 10 more QZXA (cost basis to 5300), QZFUX down to 100, QZBB gone, more cash. */
const SECOND = fidelityCsv(
  [
    { ...iraRow("CORE**"), currentValue: "$2,000.00" },
    { ...iraRow("QZXA"), quantity: "50", costBasisTotal: "$5300.00", averageCostBasis: "$106.00" },
    { ...iraRow("QZFUX"), quantity: "100", lastPrice: "$46.00", costBasisTotal: "$4000.00", averageCostBasis: "$40.00" },
    iraRow("99999Z123"),
  ],
  "Dec-16-2026 9:30 a.m ET"
);

describe("a first import of one account into a new Portfolio", () => {
  it("previews the Portfolio it would create, named from the file, its Account Type guessed, and every change", async () => {
    const res = await preview(FIRST);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ broker: "fidelity", fileDate: "2026-12-15" });
    const [account] = res.body.accounts;
    expect(account).toMatchObject({
      accountNumber: "Z90000017",
      masked: "…0017",
      accountName: "Rollover IRA",
      target: { kind: "create", name: "Fidelity Rollover IRA", accountType: "traditional_ira" },
      refused: null,
      problem: null,
      noChanges: false,
    });
    expect(account.plan.changes.map((c: { kind: string; symbol: string }) => [c.kind, c.symbol])).toEqual([
      ["added", "QZXA"],
      ["added", "QZFUX"],
      ["added", "QZBB"],
    ]);
    expect(account.plan.cash).toEqual({ from: 0, to: 1520.33 });
    expect(account.plan.skipped.map((s: { symbol: string }) => s.symbol)).toEqual(["99999Z123", "-QZXA270115C150"]);
    // Nothing is written by a preview.
    expect(await listed()).toEqual([]);
  });

  it("applies at once: creates the Portfolio, a BUY per holding at its cost basis dated the file's date, and the Cash Balance", async () => {
    const main = await manual("Main");
    await call("PATCH", `/api/portfolios/${main}`, { cashBalance: 500 });
    const res = await apply(FIRST);
    expect(res.status).toBe(200);
    const [{ portfolioId, importId }] = res.body.applied;
    expect(importId).toEqual(expect.any(Number));

    const ira = (await listed()).find((p) => p.id === portfolioId);
    expect(ira).toMatchObject({ name: "Fidelity Rollover IRA", accountType: "traditional_ira", cashBalance: 1520.33 });
    expect(ira?.positionsImport).toEqual({ account: "…0017", latest: { id: importId, fileDate: "2026-12-15" } });
    expect((await transactions(portfolioId)).map((t) => [t.symbol, t.side, t.quantity, t.price, t.executed_at]).sort()).toEqual([
      ["QZBB", "BUY", 12.5, 76, "2026-12-15T17:49:00.000Z"],
      ["QZFUX", "BUY", 123.456, 40, "2026-12-15T17:49:00.000Z"],
      ["QZXA", "BUY", 40, 100, "2026-12-15T17:49:00.000Z"],
    ]);

    // The balance counts it; Main is untouched.
    const values = (await call("GET", "/api/portfolios/values")).body.portfolios as Array<{ id: number; value: number; cash: number }>;
    expect(values.find((v) => v.id === portfolioId)?.value).toBeCloseTo(40 * 125.5 + 123.456 * 45.1 + 12.5 * 80 + 1520.33, 2);
    expect(values.find((v) => v.id === main)).toMatchObject({ cash: 500, value: 500 });
    expect(await transactions(main)).toEqual([]);
  });

  it("matches the account by its number the next time", async () => {
    const { portfolioId } = (await apply(FIRST)).body.applied[0];
    const again = await preview(SECOND);
    expect(again.body.accounts[0].target).toEqual({ kind: "matched", portfolioId, name: "Fidelity Rollover IRA" });
  });
});

describe("a later import", () => {
  it("writes only the adjusting BUYs and SELLs, leaving each Position at the file's quantity and total cost basis", async () => {
    const { portfolioId } = (await apply(FIRST)).body.applied[0];
    const res = await apply(SECOND);
    expect(res.status).toBe(200);
    const written = (await transactions(portfolioId)).filter((t) => t.executed_at.startsWith("2026-12-16"));
    expect(written.map((t) => [t.symbol, t.side, t.quantity, t.price]).sort()).toEqual([
      ["QZBB", "SELL", 12.5, 80],
      ["QZFUX", "SELL", 23.456, 46],
      ["QZXA", "BUY", 10, 130],
    ]);
    expect(await positions(portfolioId)).toEqual({ QZXA: { quantity: 50, totalCost: 5300 }, QZFUX: { quantity: 100, totalCost: 4000 } });
    expect((await listed())[0].cashBalance).toBe(2000);
  });

  it("previews the same file again as no changes", async () => {
    await apply(FIRST);
    const res = await preview(FIRST);
    expect(res.body.accounts[0]).toMatchObject({ noChanges: true, refused: null });
    expect(res.body.accounts[0].plan.changes).toEqual([]);
    // Applying it writes nothing and records no import.
    expect((await apply(FIRST)).body.applied).toEqual([]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM positions_imports").get()).toEqual({ n: 1 });
  });

  it("refuses a file older than the account's latest import", async () => {
    await apply(SECOND);
    const res = await preview(FIRST);
    expect(res.body.accounts[0].refused).toMatch(/older than/i);
    expect(res.body.accounts[0].plan).toBeNull();
    expect((await apply(FIRST)).body.applied).toEqual([]);
  });
});

describe("undo", () => {
  it("removes exactly what the latest import wrote and restores the Cash Balance it replaced", async () => {
    const { portfolioId, importId: first } = (await apply(FIRST)).body.applied[0];
    await call("POST", `/api/portfolios/${portfolioId}/transactions`, { symbol: "QZKEEP", side: "BUY", quantity: 1, price: 9, executed_at: "2026-12-15T20:00:00Z" });
    const before = { positions: await positions(portfolioId), cash: (await listed())[0].cashBalance };
    const { importId: second } = (await apply(SECOND)).body.applied[0];

    // The earlier one can't be undone while a later one stands.
    expect((await call("POST", `/api/portfolios/positions-import/${first}/undo`)).status).toBe(409);

    const res = await call("POST", `/api/portfolios/positions-import/${second}/undo`);
    expect(res.status).toBe(200);
    expect(await positions(portfolioId)).toEqual(before.positions);
    expect((await listed())[0].cashBalance).toBe(before.cash);
    expect((await listed())[0].positionsImport.latest).toEqual({ id: first, fileDate: "2026-12-15" });
    // Once undone, it can't be undone again; the file can be imported again.
    expect((await call("POST", `/api/portfolios/positions-import/${second}/undo`)).status).toBe(409);
    expect((await preview(SECOND)).body.accounts[0].refused).toBeNull();
  });

  it("undoing a Portfolio's only import forgets its account number, keeping the Portfolio, so the account is matched afresh", async () => {
    const { portfolioId, importId } = (await apply(FIRST)).body.applied[0];
    expect((await call("POST", `/api/portfolios/positions-import/${importId}/undo`)).status).toBe(200);
    expect((await listed()).map((p) => [p.id, p.cashBalance, p.positionsImport])).toEqual([[portfolioId, 0, null]]);
    expect(await transactions(portfolioId)).toEqual([]);
    expect((await preview(FIRST)).body.accounts[0].target.kind).toBe("create");
    expect((await preview(FIRST)).body.accounts[0].candidates).toEqual([{ id: portfolioId, name: "Fidelity Rollover IRA" }]);
  });

  it("leaves a Cash Balance the owner set by hand after the import", async () => {
    const { portfolioId, importId } = (await apply(FIRST)).body.applied[0];
    await call("PATCH", `/api/portfolios/${portfolioId}`, { cashBalance: 777 });
    expect((await call("POST", `/api/portfolios/positions-import/${importId}/undo`)).status).toBe(200);
    expect((await listed())[0].cashBalance).toBe(777);
  });

  it("is not found for another User's import", async () => {
    const { importId } = (await apply(FIRST)).body.applied[0];
    db.prepare("UPDATE positions_imports SET user_id = 2").run();
    expect((await call("POST", `/api/portfolios/positions-import/${importId}/undo`)).status).toBe(404);
  });
});

describe("choosing the Portfolio", () => {
  const TWO = fidelityCsv([...IRA_ROWS, ...INDIVIDUAL_ROWS]);

  it("reconciles a file with two accounts each into its own Portfolio", async () => {
    const res = await apply(TWO);
    expect(res.status).toBe(200);
    const portfolios = await listed();
    expect(portfolios.map((p) => [p.name, p.accountType, p.cashBalance])).toEqual([
      ["Fidelity Rollover IRA", "traditional_ira", 1520.33],
      ["Fidelity Individual", "taxable", 250],
    ]);
    expect(await positions(portfolios[1].id)).toEqual({ QZXA: { quantity: 10, totalCost: 1100 } });
  });

  it("imports into a manual Portfolio picked for an unknown account, and stores the account number on it", async () => {
    const ira = await manual("My IRA", "traditional_ira");
    const choices = { [IRA.account]: { portfolioId: ira }, [INDIVIDUAL.account]: { create: { name: "Brokerage", accountType: "taxable" } } };
    const shown = await preview(TWO, choices);
    expect(shown.body.accounts.map((a: { target: unknown }) => a.target)).toEqual([
      { kind: "existing", portfolioId: ira, name: "My IRA" },
      { kind: "create", name: "Brokerage", accountType: "taxable" },
    ]);
    expect(shown.body.accounts[0].candidates).toEqual([{ id: ira, name: "My IRA" }]);
    expect((await apply(TWO, choices)).status).toBe(200);
    expect((await listed()).map((p) => [p.name, p.positionsImport?.account])).toEqual([
      ["My IRA", "…0017"],
      ["Brokerage", "…0025"],
    ]);
  });

  it("can't pick a Linked Portfolio, nor create one under a name already taken", async () => {
    const linked = await manual("Linked");
    db.prepare("INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, user_id) VALUES (?, 'fake', 'A-1', 'A', 1)").run(linked);
    await manual("Taken");
    const shown = await preview(FIRST, { [IRA.account]: { portfolioId: linked } });
    expect(shown.body.accounts[0].problem).toMatch(/Linked Portfolio/);
    expect(shown.body.accounts[0].candidates).toEqual([{ id: expect.any(Number), name: "Taken" }]);
    expect((await apply(FIRST, { [IRA.account]: { portfolioId: linked } })).status).toBe(409);
    expect((await preview(FIRST, { [IRA.account]: { create: { name: "Taken", accountType: "taxable" } } })).body.accounts[0].problem).toMatch(/already/);
    expect(await transactions(linked)).toEqual([]);
  });

  it("answers 400 for a file it can't read", async () => {
    const res = await preview("Date,Symbol\n2026-01-01,QZXA\n");
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Fidelity/);
  });
});

describe("what the import leaves for the rest of El Dorado", () => {
  it("keeps its last prices for the Daily Valuation fallback, and its first day for the chart", async () => {
    const { portfolioId } = (await apply(FIRST)).body.applied[0];
    await apply(SECOND);
    expect(service.lastImportedPrice(portfolioId, "QZFUX", "2026-12-17")).toBe(46);
    expect(service.lastImportedPrice(portfolioId, "QZFUX", "2026-12-15")).toBe(45.1);
    // QZBB isn't in the second file, so the first one's price is its latest.
    expect(service.lastImportedPrice(portfolioId, "QZBB", "2026-12-17")).toBe(80);
    expect(service.lastImportedPrice(portfolioId, "QZFUX", "2026-12-14")).toBeNull();
    expect(service.importMarks(1)).toEqual([{ portfolioId, date: "2026-12-15", label: "Fidelity Rollover IRA added" }]);
  });
});
