import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import TransactionsTable, { type Tx } from "./TransactionsTable";

// The Portfolio widget's Transactions list (eodgooch/OpenTerminal#197): the Legs of a multi-leg fill show as one
// group, and a Transaction imported from a Broker says so. Server-rendered, like
// PortfolioWidget.test.tsx (no DOM in this suite).

const base = { quantity: 2, executed_at: "2026-04-01T14:30:00.000Z" };
const msft: Tx = { ...base, id: 1, symbol: "MSFT", side: "BUY", price: 410, instrument_type: "EQUITY", option_type: null, strike: null, expiration: null, source: "broker", spread_id: null };
const shortLeg: Tx = { ...base, id: 2, symbol: "SPY", side: "SELL", price: 6.4, instrument_type: "OPTION", option_type: "PUT", strike: 520, expiration: "2027-01-15", source: "broker", spread_id: "broker-order:SEED-3" };
const longLeg: Tx = { ...shortLeg, id: 3, side: "BUY", price: 4.1, strike: 510 };

const rows = (html: string) => html.match(/<tr[ >]/g)?.length ?? 0;

describe("TransactionsTable", () => {
  it("shows a multi-leg fill's Legs as one group under one heading", () => {
    const html = renderToStaticMarkup(<TransactionsTable txs={[msft, shortLeg, longLeg]} />).replace(/<!-- -->/g, "");
    expect(html.match(/data-testid="tx-group"/g)).toHaveLength(1);
    expect(html).toContain("SPY 2 Legs");
    expect(html.match(/data-spread-leg="broker-order:SEED-3"/g)).toHaveLength(2);
    expect(html).toContain("PUT $520 2027-01-15");
    expect(html).toContain("PUT $510 2027-01-15");
    // A header row, the group's heading, MSFT and the two Legs.
    expect(rows(html)).toBe(5);
  });

  it("marks a Transaction imported from a Broker, and offers no delete without onDelete", () => {
    const html = renderToStaticMarkup(<TransactionsTable txs={[msft]} />);
    expect(html).toContain("BROKER");
    expect(html).not.toContain("✕");
  });

  it("offers a delete for one imported from a Broker once its Portfolio is unlinked, still marked BROKER (eodgooch/OpenTerminal#198)", () => {
    const html = renderToStaticMarkup(<TransactionsTable txs={[msft]} onDelete={() => undefined} />);
    expect(html).toContain("BROKER");
    expect(html).toContain("✕");
  });

  it("offers a delete for a manual Transaction when given onDelete", () => {
    const manual: Tx = { ...msft, source: "manual" };
    const html = renderToStaticMarkup(<TransactionsTable txs={[manual]} onDelete={() => undefined} />);
    expect(html).toContain("✕");
    expect(html).not.toContain("BROKER");
  });
});
