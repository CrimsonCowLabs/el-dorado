import { describe, expect, it } from "vitest";
import { compareWithNyse, optionClasses, renderModule } from "./refresh-option-classes.mjs";

// A few rows in the shape of Cboe's C1 underlying reference file (cone-underlying.csv), copied
// from the real file: a 16:15 ETF that also trades GTH (SPY), a plain 16:15 ETF (DIA), a single
// stock with GTH and Curb (AAPL), an index (SPX), test symbols, and an ordinary class (FLWS).
const HEADER =
  "Symbol,Company,DPM,DPM Name,DPM EFID,DPM Firm ID,Extended-Hours Eligible,Settlement Style,Tick Type,Symbol Type,Post,Station,Options Type,Clearing,GTH Eligible,Curb Eligible,GTH DPM,GTH DPM Name,GTH DPM EFID,GTH DPM Firm ID";
const CSV = [
  HEADER,
  'SPY,SPDR S&P 500 ETF TRUST,Yes,"Susquehanna Securities, LLC",SQME,SSUS,Yes,American,penny,ETF,5,1,Standard,OCC,Yes,No,No,,,',
  "DIA,SPDR DOW JONES INDL AVERAGE ETF,Yes,Citadel Securities LLC,CEDL,CDRG,Yes,American,penny,ETF,5,1,Standard,OCC,No,No,No,,,",
  "AAPL,APPLE INC,Yes,Citadel Securities LLC,CEDL,CDRG,Yes,American,penny,Equity,8,1,Standard,OCC,Yes,Yes,No,,,",
  "SPX,S&P 500 INDEX,No,,,,Yes,European,penny,Index,1,1,Standard,OCC,Yes,Yes,No,,,",
  "FLWS,1 800 FLOWERS COM INC CL A,Yes,Belvedere Trading LLC,JAEC,BLVT,No,American,nickel,Equity,8,1,Standard,OCC,No,No,No,,,",
  "PTEST,Arca Tick Pilot Test Symbol Control,No,,,,Yes,American,nickel,Equity,10,1,Standard,OCC,Yes,No,Yes,,,",
  "NTEST,Nyse Tick Pilot Test - Control,No,,,,Yes,American,nickel,Equity,10,1,Standard,OCC,Yes,Yes,Yes,,,",
  "ZBZX,BATS Listing Test,No,,,,Yes,American,nickel,Equity,9,1,Standard,OCC,Yes,Yes,Yes,,,",
  "ZQZZT,Some Future Exchange Test,No,,,,Yes,American,nickel,ETF,9,1,Standard,OCC,Yes,No,No,,,",
  "AEHR,AEHR TEST SYS COM,Yes,\"Susquehanna Securities, LLC\",SQME,SSUS,No,American,nickel,Equity,8,1,Standard,OCC,No,No,No,,,",
].join("\r\n");

describe("optionClasses", () => {
  it("keeps 16:15 ETFs as late close, and GTH and Curb classes, leaving out indexes and test symbols", () => {
    const { lateClose, gth, curb } = optionClasses(CSV);
    expect(lateClose).toEqual(["DIA", "SPY"]);
    expect(gth).toEqual(["AAPL", "SPY"]);
    expect(curb).toEqual(["AAPL"]);
  });

  it("does not take a real company with TEST in its name for a test symbol", () => {
    const aehrInGth = [
      HEADER,
      'AEHR,AEHR TEST SYS COM,Yes,"Susquehanna Securities, LLC",SQME,SSUS,Yes,American,nickel,Equity,8,1,Standard,OCC,Yes,Yes,No,,,',
    ].join("\n");
    expect(optionClasses(aehrInGth).gth).toEqual(["AEHR"]);
  });

  it("refuses a file without the columns it needs", () => {
    expect(() => optionClasses("Symbol,Company\nSPY,SPDR")).toThrow(/Extended-Hours Eligible/);
  });
});

describe("compareWithNyse", () => {
  it("reports the classes only one exchange lists, ignoring NYSE's test symbols", () => {
    const arco = "DIA\r\nQQQ\r\nPTEST\r\nZVZZT\r\n";
    expect(compareWithNyse(["DIA", "SPY"], arco)).toEqual({ onlyCboe: ["SPY"], onlyNyse: ["QQQ"] });
  });
});

describe("renderModule", () => {
  it("writes a checked-in module with the date and the three lists", () => {
    const text = renderModule({ asOf: "2026-12-07", lateClose: ["DIA", "SPY"], gth: ["SPY"], curb: [] });
    expect(text).toContain('export const OPTION_CLASSES_AS_OF = "2026-12-07";');
    expect(text).toContain('export const LATE_CLOSE_CLASSES = Object.freeze(["DIA", "SPY"]);');
    expect(text).toContain('export const GTH_CLASSES = Object.freeze(["SPY"]);');
    expect(text).toContain("export const CURB_CLASSES = Object.freeze([]);");
    expect(text).toMatch(/GENERATED/);
  });
});
