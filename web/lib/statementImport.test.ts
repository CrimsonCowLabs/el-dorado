import { describe, expect, it } from "vitest";
import { importablePortfolios, statementImportTurn } from "./statementImport";

describe("importablePortfolios", () => {
  it("offers manual Portfolios only", () => {
    const manual = { id: 1, link: null };
    expect(importablePortfolios([manual, { id: 2, link: { brokerId: "x" } as never }])).toEqual([manual]);
  });
});

describe("statementImportTurn", () => {
  const roth = { id: 2, name: "My Roth" };

  it("names the chosen Portfolio and the tool, and carries pasted text", () => {
    const turn = statementImportTurn(roth, "  AAPL 10 @ 150\nCash 1,000  ");
    expect(turn).toContain('my Portfolio "My Roth" (id 2) with propose_statement_import');
    expect(turn).toContain("opening Transaction on the statement date at its cost basis");
    expect(turn.endsWith("Statement:\nAAPL 10 @ 150\nCash 1,000")).toBe(true);
  });

  it("points at the screenshot when nothing was pasted", () => {
    expect(statementImportTurn(roth, " ")).toMatch(/The statement is in the attached screenshot\.$/);
  });
});
