import { describe, expect, it } from "vitest";
import { accountSummary, choiceFor, describeApplied, describePlannedChange, readyToApply, type AccountPreview, type PositionsPreview } from "./positionsImport";

// A Positions Import's preview, as the Accounts page says it (ADR-0024, #103).
const plan = (over: Partial<NonNullable<AccountPreview["plan"]>> = {}) => ({ changes: [], cash: null, skipped: [], ...over });
const account = (over: Partial<AccountPreview> = {}): AccountPreview => ({
  accountNumber: "Z90000017",
  masked: "…0017",
  accountName: "Rollover IRA",
  target: { kind: "create", name: "Fidelity Rollover IRA", accountType: "traditional_ira" },
  suggested: { name: "Fidelity Rollover IRA", accountType: "traditional_ira" },
  candidates: [],
  refused: null,
  problem: null,
  plan: plan({ changes: [{ kind: "added", symbol: "QZXA", side: "BUY", quantity: 40, price: 100, from: 0, to: 40 }] }),
  noChanges: false,
  ...over,
});
const preview = (accounts: AccountPreview[]): PositionsPreview => ({ broker: "fidelity", brokerLabel: "Fidelity", fileDate: "2026-12-15", downloadedAt: "x", accounts });

describe("describePlannedChange", () => {
  it("says each adjusting Transaction with the quantity it moves from and to", () => {
    expect(describePlannedChange({ kind: "added", symbol: "QZXA", side: "BUY", quantity: 40, price: 100, from: 0, to: 40 })).toBe("Buy 40 QZXA at $100.00 · new holding");
    expect(describePlannedChange({ kind: "increased", symbol: "QZXA", side: "BUY", quantity: 10, price: 130, from: 30, to: 40 })).toBe("Buy 10 QZXA at $130.00 · 30 → 40");
    expect(describePlannedChange({ kind: "decreased", symbol: "QZFUX", side: "SELL", quantity: 26.544, price: 45.1, from: 150, to: 123.456 })).toBe(
      "Sell 26.544 QZFUX at $45.10 · 150 → 123.456"
    );
    expect(describePlannedChange({ kind: "closed", symbol: "QZGONE", side: "SELL", quantity: 5, price: 61.5, from: 5, to: 0 })).toBe(
      "Sell 5 QZGONE at $61.50 · no longer in the file"
    );
  });

  it("drops float noise from a fractional quantity", () => {
    expect(describePlannedChange({ kind: "decreased", symbol: "Q", side: "SELL", quantity: 23.456000000000003, price: 1, from: 1, to: 0.1 + 0.2 })).toBe("Sell 23.456 Q at $1.00 · 1 → 0.3");
  });
});

describe("accountSummary", () => {
  it("counts the changes by kind, and the cash", () => {
    const p = plan({
      changes: [
        { kind: "added", symbol: "A", side: "BUY", quantity: 1, price: 1, from: 0, to: 1 },
        { kind: "added", symbol: "B", side: "BUY", quantity: 1, price: 1, from: 0, to: 1 },
        { kind: "decreased", symbol: "C", side: "SELL", quantity: 1, price: 1, from: 2, to: 1 },
        { kind: "closed", symbol: "D", side: "SELL", quantity: 1, price: 1, from: 1, to: 0 },
      ],
      cash: { from: 0, to: 1520.33 },
    });
    expect(accountSummary(account({ plan: p }))).toBe("2 added · 1 fewer · 1 closed · cash $0.00 → $1,520.33");
  });

  it("says no changes, or why the account is left out", () => {
    expect(accountSummary(account({ plan: plan(), noChanges: true }))).toBe("No changes");
    expect(accountSummary(account({ plan: null, refused: "This file is older." }))).toBe("This file is older.");
  });
});

describe("choiceFor", () => {
  it("sends an unknown account's chosen target, and nothing for a matched one", () => {
    expect(choiceFor({ kind: "existing", portfolioId: 3, name: "My IRA" })).toEqual({ portfolioId: 3 });
    expect(choiceFor({ kind: "create", name: "IRA", accountType: "roth_ira" })).toEqual({ create: { name: "IRA", accountType: "roth_ira" } });
    expect(choiceFor({ kind: "matched", portfolioId: 3, name: "My IRA" })).toBeUndefined();
  });
});

describe("readyToApply", () => {
  it("is ready while some account has changes and none has a problem", () => {
    expect(readyToApply(preview([account()]))).toBe(true);
    expect(readyToApply(preview([account({ noChanges: true, plan: plan() })]))).toBe(false);
    expect(readyToApply(preview([account(), account({ problem: "name taken", plan: null })]))).toBe(false);
    expect(readyToApply(preview([account(), account({ refused: "older", plan: null })]))).toBe(true);
  });
});

describe("describeApplied", () => {
  it("names the Portfolios it changed", () => {
    const shown = preview([account(), account({ accountNumber: "Z2", masked: "…0025", target: { kind: "matched", portfolioId: 9, name: "Brokerage" } })]);
    expect(describeApplied([{ accountNumber: "Z90000017", portfolioId: 8, importId: 1 }], shown)).toBe("Imported …0017 into Fidelity Rollover IRA.");
    expect(
      describeApplied(
        [
          { accountNumber: "Z90000017", portfolioId: 8, importId: 1 },
          { accountNumber: "Z2", portfolioId: 9, importId: 2 },
        ],
        shown
      )
    ).toBe("Imported …0017 into Fidelity Rollover IRA, and …0025 into Brokerage.");
    expect(describeApplied([], shown)).toBe("Nothing to import: no account had changes.");
  });
});
