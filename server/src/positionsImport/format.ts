// The shapes a Positions Import's parsers (ADR-0024, #103) read a broker's positions file into,
// and the helpers they share for reading one: CSV cells, numbers, and an ET wall-clock time.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";

/**
 * What a row of a positions file is: a `security` (a stock, fund or anything else with a symbol
 * and a quantity, priced or not), `cash` (a sweep or money-market row: only its value counts), an
 * `option`, or `other` (a row that is no holding, such as pending activity).
 */
export type PositionsRowKind = "security" | "cash" | "option" | "other";

/** One row of one account, its figures read as numbers; null where the file says unknown or nothing. */
export type PositionsRow = {
  symbol: string;
  description: string;
  kind: PositionsRowKind;
  quantity: number | null;
  lastPrice: number | null;
  currentValue: number | null;
  costBasisTotal: number | null;
  averageCostBasis: number | null;
};

/** One of the file's accounts, told apart by the broker's account number. */
export type PositionsAccount = { number: string; name: string; rows: PositionsRow[] };

/** A parsed positions file: whose format it is, when it was downloaded, and its accounts in file order. */
export type PositionsFile = {
  /** The parser's id, such as "fidelity". */
  broker: string;
  /** The ET date the file was downloaded on (YYYY-MM-DD): the date its adjusting Transactions take. */
  date: string;
  /** When it was downloaded (ISO 8601, UTC), which orders one file against another. */
  downloadedAt: string;
  accounts: PositionsAccount[];
};

/** One broker's positions file format. */
export interface PositionsParser {
  /** Its id, stored with each import: "fidelity". */
  broker: string;
  /** The broker's name, for messages: "Fidelity". */
  label: string;
  /** Whether `text` looks like this broker's file (by its header), before it is parsed. */
  recognizes(text: string): boolean;
  /** Reads the file; throws PositionsFileError for one it can't. */
  parse(text: string): PositionsFile;
}

/** A positions file that can't be read, with why, for the owner. */
export class PositionsFileError extends Error {}

/**
 * Reads CSV text into rows of cells: quoted cells (with "" for a quote, and commas or line breaks
 * inside), CRLF or LF endings, and a leading UTF-8 BOM dropped.
 */
export function readCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

/**
 * A money, quantity or percent cell as a number: `$1,234.56`, `+$12.83`, `-$2.83`, `12.5`,
 * `4.10%`. Null for `--`, an empty cell, or anything else that isn't a number.
 */
export function readNumber(cell: string | undefined): number | null {
  const s = (cell ?? "").trim().replace(/[$,%\s]/g, "");
  if (s === "" || s === "--" || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  return Number(s);
}

/**
 * The UTC instant of an ET wall-clock time (date YYYY-MM-DD, minutes since midnight), as ISO 8601:
 * whichever of EST and EDT puts the instant at that ET time.
 */
export function etWallTimeToIso(date: string, minutes: number): string {
  const midnightUtc = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000;
  for (const offsetHours of [5, 4]) {
    const at = new Date(midnightUtc + offsetHours * 3_600_000);
    const clock = etClock(at);
    if (clock.date === date && clock.minutes === minutes) return at.toISOString();
  }
  // A wall time the clocks skip (2:30 a.m. on the spring change): standard time's.
  return new Date(midnightUtc + 5 * 3_600_000).toISOString();
}
