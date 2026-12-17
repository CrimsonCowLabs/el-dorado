import { describe, expect, it } from "vitest";
import { fidelityCsv, INDIVIDUAL_ROWS, IRA_ROWS } from "./fidelityFixture.js";
import { parsePositionsFile, PositionsFileError } from "./parsers.js";

// The positions file parsers (ADR-0024, #103), one per broker behind one interface; Fidelity's
// Portfolio Positions CSV is the first. Fed the synthetic fixture only.
describe("parsePositionsFile with Fidelity's Portfolio Positions CSV", () => {
  const file = parsePositionsFile(fidelityCsv([...IRA_ROWS, ...INDIVIDUAL_ROWS]));

  it("knows it is Fidelity's, and reads the footer's download date and time (ET)", () => {
    expect(file.broker).toBe("fidelity");
    expect(file.date).toBe("2026-12-15");
    // 12:49 p.m. ET in December is 17:49 UTC.
    expect(file.downloadedAt).toBe("2026-12-15T17:49:00.000Z");
  });

  it("tells the accounts apart by account number, in file order", () => {
    expect(file.accounts.map((a) => [a.number, a.name, a.rows.length])).toEqual([
      ["Z90000017", "Rollover IRA", 6],
      ["Z90000025", "Individual", 2],
    ]);
  });

  it("reads money with $, signs and thousands separators, fractional quantities, and -- as unknown", () => {
    const [ira] = file.accounts;
    const row = (symbol: string) => ira.rows.find((r) => r.symbol === symbol);
    expect(row("QZFUX")).toMatchObject({ kind: "security", quantity: 123.456, lastPrice: 45.1, costBasisTotal: 4938.24, averageCostBasis: 40 });
    expect(row("QZBB")).toMatchObject({ currentValue: 1000 });
    expect(row("99999Z123")).toMatchObject({ kind: "security", quantity: 100, lastPrice: null, currentValue: null, costBasisTotal: null });
  });

  it("marks a sweep row (symbol ending **) as cash, keeping only its value", () => {
    expect(file.accounts[0].rows[0]).toMatchObject({ symbol: "CORE**", kind: "cash", quantity: null, lastPrice: null, currentValue: 1520.33 });
    expect(file.accounts[1].rows[0]).toMatchObject({ kind: "cash", currentValue: 250 });
  });

  it("marks an option row, which Fidelity writes with a leading ' -'", () => {
    expect(file.accounts[0].rows.find((r) => r.kind === "option")).toMatchObject({ symbol: "-QZXA270115C150", description: "QZXA JAN 15 2027 $150 CALL" });
  });

  it("reads a file with no BOM and LF endings too", () => {
    const plain = fidelityCsv(IRA_ROWS).replace(/^﻿/, "").replace(/\r\n/g, "\n");
    expect(parsePositionsFile(plain).accounts[0].rows).toHaveLength(6);
  });

  it("reads an a.m. time and a summer (EDT) date", () => {
    expect(parsePositionsFile(fidelityCsv(IRA_ROWS, "Jul-01-2026 9:05 a.m ET")).downloadedAt).toBe("2026-07-01T13:05:00.000Z");
    expect(parsePositionsFile(fidelityCsv(IRA_ROWS, "Jul-01-2026 12:05 a.m ET")).downloadedAt).toBe("2026-07-01T04:05:00.000Z");
  });
});

describe("parsePositionsFile refuses", () => {
  it("a file no parser knows", () => {
    expect(() => parsePositionsFile("Date,Symbol,Shares\n2026-01-01,QZXA,1\n")).toThrow(PositionsFileError);
  });

  it("a Fidelity file without its download date", () => {
    const noDate = fidelityCsv(IRA_ROWS).replace(/"Date downloaded [^"]*"/, "");
    expect(() => parsePositionsFile(noDate)).toThrow(/date/i);
  });

  it("a Fidelity file with no holdings", () => {
    expect(() => parsePositionsFile(fidelityCsv([]))).toThrow(/no accounts/i);
  });
});
