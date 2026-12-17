// A SYNTHETIC Fidelity Portfolio Positions CSV for tests (#103): every account number, symbol,
// name and amount here is invented. This repo is public: never put a real export in it.
//
// Built rather than stored as a .csv so its byte-level quirks (a UTF-8 BOM, CRLF line endings, a
// trailing comma on each row) survive git and editors exactly as Fidelity writes them.

/** One row as Fidelity writes it: every column a string, `--` for unknown, "" for empty. */
export type FidelityRow = {
  account: string;
  accountName: string;
  symbol: string;
  description: string;
  quantity?: string;
  lastPrice?: string;
  lastPriceChange?: string;
  currentValue?: string;
  costBasisTotal?: string;
  averageCostBasis?: string;
  type?: string;
};

export const FIDELITY_HEADER = [
  "Account number",
  "Account name",
  "Symbol",
  "Description",
  "Quantity",
  "Last price",
  "Last price change",
  "Current value",
  "Today's gain/loss dollar",
  "Today's gain/loss percent",
  "Total gain/loss dollar",
  "Total gain/loss percent",
  "Percent of account",
  "Cost basis total",
  "Average cost basis",
  "Type",
];

const quoteIfNeeded = (cell: string) => (/[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell);

/** Fidelity's footer: disclaimer paragraphs, quoted, one with a comma and a doubled quote, then the download line. */
const footer = (downloaded: string) => [
  "",
  '"The data and information in this spreadsheet is provided to you solely for your use and is not for distribution, and is not investment advice."',
  '"Brokerage services are provided by an invented firm for this test fixture. ""Synthetic"" values only."',
  '"Values are as of the time of download, and may be delayed."',
  "",
  `"Date downloaded ${downloaded}"`,
];

/** A whole file: BOM, header, rows (each with a trailing comma), a blank line and the footer, CRLF throughout. */
export function fidelityCsv(rows: FidelityRow[], downloaded = "Dec-15-2026 12:49 p.m ET"): string {
  const body = rows.map((r) =>
    [
      r.account,
      r.accountName,
      r.symbol,
      r.description,
      r.quantity ?? "",
      r.lastPrice ?? "",
      r.lastPriceChange ?? "",
      r.currentValue ?? "",
      "",
      "",
      "",
      "",
      "",
      r.costBasisTotal ?? "",
      r.averageCostBasis ?? "",
      r.type ?? "Cash",
    ]
      .map(quoteIfNeeded)
      .join(",") + ","
  );
  return "﻿" + [FIDELITY_HEADER.join(",") + ",", ...body, ...footer(downloaded)].join("\r\n") + "\r\n";
}

export const IRA = { account: "Z90000017", accountName: "Rollover IRA" };
export const INDIVIDUAL = { account: "Z90000025", accountName: "Individual" };

/** The IRA's rows: a sweep, a stock, a mutual fund with a fractional quantity, an ETF, a delisted CUSIP and an option. */
export const IRA_ROWS: FidelityRow[] = [
  { ...IRA, symbol: "CORE**", description: "HELD IN MONEY MARKET", currentValue: "$1520.33" },
  { ...IRA, symbol: "QZXA", description: "QUARTZ EXAMPLE CORP", quantity: "40", lastPrice: "$125.50", lastPriceChange: "+$1.25", currentValue: "$5020.00", costBasisTotal: "$4000.00", averageCostBasis: "$100.00" },
  { ...IRA, symbol: "QZFUX", description: "QZ FICTIONAL INDEX FUND", quantity: "123.456", lastPrice: "$45.10", lastPriceChange: "-$0.12", currentValue: "$5567.87", costBasisTotal: "$4938.24", averageCostBasis: "$40.00" },
  { ...IRA, symbol: "QZBB", description: "BRAVO BOND ETF", quantity: "12.5", lastPrice: "$80.00", lastPriceChange: "+$0.00", currentValue: "$1,000.00", costBasisTotal: "$950.00", averageCostBasis: "$76.00" },
  { ...IRA, symbol: "99999Z123", description: "DEFUNCT HOLDINGS INC", quantity: "100", lastPrice: "--", lastPriceChange: "--", currentValue: "--", costBasisTotal: "--", averageCostBasis: "--" },
  { ...IRA, symbol: " -QZXA270115C150", description: "QZXA JAN 15 2027 $150 CALL", quantity: "1", lastPrice: "$2.10", lastPriceChange: "-$2.83", currentValue: "$210.00", costBasisTotal: "$150.00", averageCostBasis: "$1.50", type: "Margin" },
];

/** The individual account's rows: a sweep and one stock. */
export const INDIVIDUAL_ROWS: FidelityRow[] = [
  { ...INDIVIDUAL, symbol: "SPQXX**", description: "HELD IN MONEY MARKET", currentValue: "$250.00" },
  { ...INDIVIDUAL, symbol: "QZXA", description: "QUARTZ EXAMPLE CORP", quantity: "10", lastPrice: "$125.50", lastPriceChange: "+$12.83", currentValue: "$1255.00", costBasisTotal: "$1100.00", averageCostBasis: "$110.00" },
];
