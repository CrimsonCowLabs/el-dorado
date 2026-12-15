import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { STATEMENT_IMPORT_ARGS } from "./__fixtures__/brokerageStatement.js";

// Importing a statement as Pending Actions (#59): the fixture statement's holdings become opening
// Transactions and its cash a SET_CASH, none written until confirmed, and a Linked Portfolio is
// refused. Same tmp-DB, real-express pattern as routes/cashBalance.test.ts.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let runProposeStatementImportTool: (typeof import("./statementTools.js"))["runProposeStatementImportTool"];
let baseUrl: string;
let close: () => void;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-statement-import-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ runProposeStatementImportTool } = await import("./statementTools.js"));
  const { pendingActionsRouter } = await import("../routes/pendingActions.js");
  const app = express();
  app.use(express.json());
  app.use((await import("../auth.js")).actAs());
  app.use("/api/portfolios", pendingActionsRouter);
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

beforeEach(() => {
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM pending_actions").run();
  db.prepare("DELETE FROM portfolio_links").run();
  db.prepare("DELETE FROM portfolios").run();
});

async function post(path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const portfolio = (name: string) => Number(db.prepare("INSERT INTO portfolios (user_id, name) VALUES (1, ?)").run(name).lastInsertRowid);
const transactions = (id: number) => db.prepare("SELECT * FROM transactions WHERE portfolio_id = ? ORDER BY id").all(id) as Array<Record<string, unknown>>;
const pending = (id: number) =>
  (db.prepare("SELECT * FROM pending_actions WHERE portfolio_id = ? AND status = 'pending' ORDER BY id").all(id) as Array<{
    id: number;
    operation: string;
    payload: string;
  }>).map((pa) => ({ ...pa, payload: JSON.parse(pa.payload) }));
const cashOf = (id: number) => db.prepare("SELECT cash_balance, cash_updated_at FROM portfolios WHERE id = ?").get(id) as { cash_balance: number; cash_updated_at: string | null };

describe("propose_statement_import", () => {
  it("proposes the fixture statement's holdings as opening Transactions on its date at cost basis, and its cash as SET_CASH", async () => {
    const roth = portfolio("Roth");
    const result = await runProposeStatementImportTool({ portfolio: "roth", ...STATEMENT_IMPORT_ARGS }, { userId: 1 });
    expect(result).toMatchObject({
      ok: true,
      portfolio: "Roth",
      statementDate: "2026-03-31",
      skipped: [],
      proposed: [
        { instrument: "AAPL", side: "BUY", quantity: 10, price: 150 },
        { instrument: "VTI", side: "BUY", quantity: 25.5, price: 200 },
        { instrument: "MSFT 2026-06-19 400 CALL", side: "BUY", quantity: 2, price: 5.25 },
        { instrument: "SPY 2026-04-17 500 PUT", side: "SELL", quantity: 1, price: 3.1 },
      ],
      cash: { cash: 12345.67 },
    });
    const actions = pending(roth);
    expect(actions.map((a) => a.operation)).toEqual(["ADD", "ADD", "ADD", "ADD", "SET_CASH"]);
    expect(actions[0].payload).toMatchObject({ symbol: "AAPL", side: "BUY", quantity: 10, price: 150, executed_at: "2026-03-31T12:00:00.000Z", instrument_type: "EQUITY" });
    expect(actions[2].payload).toMatchObject({ symbol: "MSFT", instrument_type: "OPTION", option_type: "CALL", strike: 400, expiration: "2026-06-19" });
    expect(actions[4].payload).toEqual({ cash: 12345.67 });

    // Nothing is written until confirmed.
    expect(transactions(roth)).toEqual([]);
    expect(cashOf(roth)).toEqual({ cash_balance: 0, cash_updated_at: null });

    const buy = await post(`/api/portfolios/${roth}/pending-actions/${actions[0].id}/confirm`, actions[0].payload);
    expect(buy.status).toBe(201);
    expect(transactions(roth)).toMatchObject([{ symbol: "AAPL", side: "BUY", quantity: 10, price: 150, source: "ai", pending_action_id: actions[0].id }]);
    expect((await post(`/api/portfolios/${roth}/pending-actions/${actions[4].id}/confirm`, { cash: 12345.67 })).status).toBe(200);
    expect(cashOf(roth).cash_balance).toBe(12345.67);
    expect(pending(roth)).toHaveLength(3);
  });

  it("leaves out a holding the Portfolio already has trade history for, or already has an opening one pending for", async () => {
    const ira = portfolio("IRA");
    db.prepare("INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (1, ?, 'AAPL', 'BUY', 5, 120, '2025-01-02T15:00:00Z')").run(ira);
    // A different option on MSFT is not the same instrument.
    db.prepare(
      "INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration) VALUES (1, ?, 'MSFT', 'BUY', 1, 2, '2025-01-02T15:00:00Z', 'OPTION', 'CALL', 450, '2026-06-19')"
    ).run(ira);
    const first = await runProposeStatementImportTool({ portfolio: ira, ...STATEMENT_IMPORT_ARGS, cash: undefined }, { userId: 1 });
    expect(first).toMatchObject({ ok: true, skipped: [{ instrument: "AAPL", reason: expect.stringMatching(/trade history/) }], cash: null });
    if (!first.ok) return;
    expect(first.proposed.map((p) => p.instrument)).toEqual(["VTI", "MSFT 2026-06-19 400 CALL", "SPY 2026-04-17 500 PUT"]);

    // Importing it again proposes no second opening Transaction for any of them.
    const again = await runProposeStatementImportTool({ portfolio: ira, ...STATEMENT_IMPORT_ARGS }, { userId: 1 });
    expect(again).toMatchObject({ ok: true, proposed: [], cash: { cash: 12345.67 } });
    if (!again.ok) return;
    expect(again.skipped.map((s) => s.reason)).toEqual([expect.stringMatching(/trade history/), ...Array(3).fill(expect.stringMatching(/already pending/))]);
  });

  it("refuses a Linked Portfolio and proposes nothing", async () => {
    const broker = portfolio("Broker");
    db.prepare("INSERT INTO portfolio_links (user_id, portfolio_id, broker_id, account_id, account_name) VALUES (1, ?, 'fake', 'M-1', 'Margin')").run(broker);
    const result = await runProposeStatementImportTool({ portfolio: "Broker", ...STATEMENT_IMPORT_ARGS }, { userId: 1 });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Linked Portfolio/) });
    expect(pending(broker)).toEqual([]);
  });

  it("proposes nothing at all when one holding is bad, saying which", async () => {
    const id = portfolio("Taxable");
    const holdings = [...STATEMENT_IMPORT_ARGS.holdings, { symbol: "QQQ", quantity: 3, average_cost: 10, instrument_type: "OPTION" }];
    const result = await runProposeStatementImportTool({ portfolio: id, ...STATEMENT_IMPORT_ARGS, holdings }, { userId: 1 });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/holding 5 \(QQQ\).*option_type/) });
    expect(pending(id)).toEqual([]);
  });

  it("refuses a bad statement date, no holdings list, or nothing to propose", async () => {
    portfolio("Taxable");
    expect(await runProposeStatementImportTool({ portfolio: "Taxable", ...STATEMENT_IMPORT_ARGS, statement_date: "03/31/2026" }, { userId: 1 })).toMatchObject({ ok: false });
    expect(await runProposeStatementImportTool({ portfolio: "Taxable", ...STATEMENT_IMPORT_ARGS, statement_date: "2026-02-30" }, { userId: 1 })).toMatchObject({ ok: false });
    expect(await runProposeStatementImportTool({ portfolio: "Taxable", statement_date: "2026-03-31" }, { userId: 1 })).toMatchObject({ ok: false });
    expect(await runProposeStatementImportTool({ portfolio: "Taxable", statement_date: "2026-03-31", holdings: [] }, { userId: 1 })).toMatchObject({ ok: false });
    expect(await runProposeStatementImportTool({ portfolio: "Nope", ...STATEMENT_IMPORT_ARGS }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/"Taxable"/) });
  });

  it("takes a cash-only statement as just a SET_CASH", async () => {
    const id = portfolio("HSA");
    const result = await runProposeStatementImportTool({ portfolio: "HSA", statement_date: "2026-03-31", holdings: [], cash: -50 }, { userId: 1 });
    expect(result).toMatchObject({ ok: true, proposed: [], cash: { cash: -50 } });
    expect(pending(id).map((a) => a.operation)).toEqual(["SET_CASH"]);
  });
});
