import { describe, expect, it } from "vitest";
import { redactRecord, shapeOf } from "./redact.js";

const text = (value) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }] });

describe("redaction", () => {
  it("keeps field names and value types only", () => {
    expect(shapeOf({ a: "2026-12-15T15:00:00Z", b: "2026-12-18", c: "12.50", d: 3, e: [{ f: true }], g: null, h: [] })).toEqual({
      a: "string (date-time)",
      b: "string (date)",
      c: "string (decimal)",
      d: "number",
      e: [{ f: "boolean" }],
      g: null,
      h: [],
    });
  });

  it("cuts account numbers and balances out of errors, arguments and text answers too", () => {
    const record = {
      calls: [
        { purpose: "accounts", tool: "get_accounts", result: text({ accounts: [{ accountNumber: "RH-0042-7781", cash: 1234.56 }] }) },
        { purpose: "balances", tool: "get_balance", arguments: { account: "RH-0042-7781" }, error: "No balance for RH-0042-7781: 1234.56 is held, 98765.43 pending" },
        { purpose: "positions", tool: "get_positions", result: text("You hold 17.25 AAPL in RH-0042-7781 worth $3,000.10") },
        { purpose: "quotes", tool: "get_quotes", result: text({ note: "for RH-0042-7781" }) },
      ],
      analysis: { accounts: { found: 1 } },
      rateLimits: { status429: [], headers: [] },
    };
    const out = JSON.stringify(redactRecord(record, "data/probe/robinhood/check/x.json"));
    for (const secret of ["RH-0042-7781", "1234.56", "98765.43", "17.25", "3,000.10"]) expect(out).not.toContain(secret);
    expect(out).toContain("accountNumber");
  });
});
