// Fidelity's Portfolio Positions CSV (ADR-0024, #103), as Fidelity's site downloads it: a UTF-8
// BOM, CRLF endings and a trailing comma on each row; a header naming the columns (matched by
// name, in any case); one row per holding per account, the accounts told apart by account number;
// money as `$`-prefixed strings with signs, `--` for unknown. A sweep row's symbol ends `**` and
// has only a Current value; an option's is written ` -AAPL250117C150`. After a blank line come
// quoted disclaimer paragraphs and `"Date downloaded Dec-15-2026 12:49 p.m ET"`, the file's date.
import { etWallTimeToIso, PositionsFileError, readCsv, readNumber, type PositionsAccount, type PositionsParser, type PositionsRowKind } from "./format.js";

const COLUMNS = {
  account: "account number",
  accountName: "account name",
  symbol: "symbol",
  description: "description",
  quantity: "quantity",
  lastPrice: "last price",
  currentValue: "current value",
  costBasisTotal: "cost basis total",
  averageCostBasis: "average cost basis",
} as const;

const normal = (header: string) => header.trim().toLowerCase().replace(/\s+/g, " ");

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DOWNLOADED = /Date downloaded\s+([A-Za-z]{3})-(\d{1,2})-(\d{4})\s+(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?/i;

/** The footer's download date and time (ET), or null when the file has none. */
function downloaded(cells: string[][]): { date: string; downloadedAt: string } | null {
  for (const row of cells) {
    const m = DOWNLOADED.exec(row.join(","));
    if (!m) continue;
    const month = MONTHS.indexOf(m[1].toLowerCase());
    if (month < 0) return null;
    const date = `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`;
    const hour12 = Number(m[4]) % 12;
    const minutes = (hour12 + (m[6].toLowerCase() === "p" ? 12 : 0)) * 60 + Number(m[5]);
    return { date, downloadedAt: etWallTimeToIso(date, minutes) };
  }
  return null;
}

/** What a row is, by Fidelity's conventions: `**` a sweep, a leading `-` an option. */
function kindOf(symbol: string, description: string): PositionsRowKind {
  if (symbol.endsWith("**") || /money market/i.test(description)) return "cash";
  if (symbol.startsWith("-")) return "option";
  if (/^pending activity$/i.test(symbol) || symbol === "") return "other";
  return "security";
}

export const fidelityParser: PositionsParser = {
  broker: "fidelity",
  label: "Fidelity",
  recognizes(text) {
    const first = readCsv(text.slice(0, 2_000))[0] ?? [];
    const headers = new Set(first.map(normal));
    return headers.has(COLUMNS.account) && headers.has(COLUMNS.symbol) && headers.has(COLUMNS.costBasisTotal);
  },
  parse(text) {
    const [header = [], ...rest] = readCsv(text);
    const index = new Map(header.map((h, i) => [normal(h), i]));
    const col = (row: string[], name: string) => {
      const i = index.get(name);
      return i === undefined ? "" : (row[i] ?? "").trim();
    };
    const when = downloaded(rest);
    if (!when) throw new PositionsFileError("This Fidelity file has no \"Date downloaded\" line, so its date is unknown. Download it again from Fidelity's Positions page.");

    const accounts = new Map<string, PositionsAccount>();
    // The holdings end at the first blank line; the footer follows.
    for (const row of rest) {
      if (row.every((c) => c.trim() === "")) break;
      const number = col(row, COLUMNS.account);
      if (number === "") continue;
      const symbol = col(row, COLUMNS.symbol).replace(/^-\s*/, "-");
      const description = col(row, COLUMNS.description);
      const account = accounts.get(number) ?? { number, name: col(row, COLUMNS.accountName), rows: [] };
      accounts.set(number, account);
      account.rows.push({
        symbol,
        description,
        kind: kindOf(symbol, description),
        quantity: readNumber(col(row, COLUMNS.quantity)),
        lastPrice: readNumber(col(row, COLUMNS.lastPrice)),
        currentValue: readNumber(col(row, COLUMNS.currentValue)),
        costBasisTotal: readNumber(col(row, COLUMNS.costBasisTotal)),
        averageCostBasis: readNumber(col(row, COLUMNS.averageCostBasis)),
      });
    }
    if (accounts.size === 0) throw new PositionsFileError("This Fidelity file lists no accounts.");
    return { broker: "fidelity", ...when, accounts: [...accounts.values()] };
  },
};
