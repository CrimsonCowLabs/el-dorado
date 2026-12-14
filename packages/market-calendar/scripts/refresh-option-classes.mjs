#!/usr/bin/env node
// @ts-check
// Refreshes optionClasses.generated.js, the snapshot of which equity and ETF option classes trade
// outside 09:30–16:00 ET (ADR-0012, eodgooch/OpenTerminal#211). Run it with:
//
//   npm run refresh-option-classes -w packages/market-calendar
//
// It fetches Cboe's public C1 Underlying Reference Data File and keeps three lists from it:
//   - late close: ETF classes whose regular session runs to 16:15 (`Extended-Hours Eligible`
//     on an ETF; Cboe notice C2026100602 says these get no Curb, their 16:00–16:15 is RTH),
//   - GTH: classes in the morning Global Trading Hours session (`GTH Eligible`),
//   - Curb: classes in the 16:00–16:15 Curb session (`Curb Eligible`).
// Index classes (SPX, XSP, RUT, VIX...) are left out: their own Global Trading Hours calendar is
// out of scope. So are exchange test symbols. It then prints any difference between its late-close
// list and NYSE Arca Options' "4:15 p.m. Options Late Close Exceptions" CSV, which should agree.

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const CBOE_URL = "https://cdn.cboe.com/data/us/options/market_statistics/symbol_reference/cone-underlying.csv";
export const NYSE_ARCO_URL = "https://www.nyse.com/publicdocs/nyse/markets/arca-options/Options_Late_Close_ARCO.csv";
const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "optionClasses.generated.js");

/** Exchange test symbols seen in the Cboe and NYSE files. Others are caught by the rules in isTestSymbol. */
const TEST_SYMBOLS = new Set(["PTEST", "NTEST", "BTEST", "ZTEST", "ZTST", "ZBZX", "ZVZZT", "ZWZZT", "ZXZZT", "ZJZZT", "ZZK", "IGZ"]);

/**
 * Whether a row is an exchange test symbol rather than a tradable class: a known one, NASDAQ's
 * Z?ZZT pattern, or a class with no DPM whose name says "test" (a real company with TEST in its
 * name, such as AEHR TEST SYS, has a DPM).
 * @param {string} symbol
 * @param {Record<string, string>} [row]
 */
function isTestSymbol(symbol, row) {
  if (TEST_SYMBOLS.has(symbol) || /^Z[A-Z]ZZT$/.test(symbol)) return true;
  return !!row && row["DPM"] !== "Yes" && /\btest\b/i.test(row["Company"] ?? "");
}

/**
 * Parses CSV text (RFC 4180: quoted fields may hold commas, quotes are doubled) into rows of cells.
 * @param {string} text
 * @returns {string[][]}
 */
function parseCsv(text) {
  /** @type {string[][]} */
  const rows = [];
  /** @type {string[]} */
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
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
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const REQUIRED = ["Symbol", "Company", "DPM", "Symbol Type", "Extended-Hours Eligible", "GTH Eligible", "Curb Eligible"];

/**
 * The three class lists from the text of Cboe's cone-underlying.csv, each sorted and unique.
 * @param {string} csv
 * @returns {{ lateClose: string[], gth: string[], curb: string[] }}
 */
export function optionClasses(csv) {
  const [header, ...body] = parseCsv(csv);
  const missing = REQUIRED.filter((name) => !header?.includes(name));
  if (missing.length > 0) throw new Error(`Cboe's file is missing the column(s) ${missing.join(", ")}: its format changed`);
  const lateClose = new Set();
  const gth = new Set();
  const curb = new Set();
  for (const cells of body) {
    /** @type {Record<string, string>} */
    const row = Object.fromEntries(header.map((name, i) => [name, (cells[i] ?? "").trim()]));
    const symbol = row["Symbol"].toUpperCase();
    if (!symbol || row["Symbol Type"] === "Index" || isTestSymbol(symbol, row)) continue;
    if (row["Extended-Hours Eligible"] === "Yes" && row["Symbol Type"] === "ETF") lateClose.add(symbol);
    if (row["GTH Eligible"] === "Yes") gth.add(symbol);
    if (row["Curb Eligible"] === "Yes") curb.add(symbol);
  }
  const sorted = (/** @type {Set<string>} */ s) => [...s].sort();
  return { lateClose: sorted(lateClose), gth: sorted(gth), curb: sorted(curb) };
}

/**
 * The difference between our late-close list and NYSE's late-close CSV (one symbol per line),
 * NYSE's test symbols aside.
 * @param {string[]} lateClose
 * @param {string} nyseCsv
 */
export function compareWithNyse(lateClose, nyseCsv) {
  const nyse = new Set(
    nyseCsv
      .split(/\r?\n/)
      .map((s) => s.trim().toUpperCase())
      .filter((s) => s !== "" && !isTestSymbol(s))
  );
  const ours = new Set(lateClose);
  return {
    onlyCboe: lateClose.filter((s) => !nyse.has(s)),
    onlyNyse: [...nyse].filter((s) => !ours.has(s)).sort(),
  };
}

/** @param {string[]} list */
const literal = (list) => `Object.freeze([${list.map((s) => JSON.stringify(s)).join(", ")}])`;

/**
 * The text of optionClasses.generated.js.
 * @param {{ asOf: string, lateClose: string[], gth: string[], curb: string[] }} classes
 */
export function renderModule({ asOf, lateClose, gth, curb }) {
  return `// @ts-check
// GENERATED by scripts/refresh-option-classes.mjs from Cboe's C1 Underlying Reference Data File
// (${CBOE_URL}).
// Do not edit by hand: run \`npm run refresh-option-classes -w packages/market-calendar\`.

/** The ET date this snapshot was taken, YYYY-MM-DD. A test fails once it is more than 90 days old. */
export const OPTION_CLASSES_AS_OF = ${JSON.stringify(asOf)};

/** ETF option classes whose regular session (RTH) runs to 16:15 ET instead of 16:00. */
export const LATE_CLOSE_CLASSES = ${literal(lateClose)};

/** Option classes with a Global Trading Hours (GTH) session on Cboe C1, 07:30–09:25 ET. */
export const GTH_CLASSES = ${literal(gth)};

/** Option classes with a Curb session on Cboe C1, 16:00–16:15 ET. */
export const CURB_CLASSES = ${literal(curb)};
`;
}

/** @param {string} url */
async function fetchText(url) {
  const res = await fetch(url, { headers: { "user-agent": "el-dorado-market-calendar-refresh" } });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const classes = optionClasses(await fetchText(CBOE_URL));
  if (classes.lateClose.length === 0 || classes.gth.length === 0) throw new Error("Cboe's file lists no extended-hours classes: refusing to write an empty snapshot");
  // The ET date. Not etClock from ../index.js: that imports the module this writes, so a missing
  // or broken snapshot would stop the script that repairs it.
  const asOf = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
  writeFileSync(OUT, renderModule({ asOf, ...classes }));
  console.log(`Wrote ${OUT} as of ${asOf}: ${classes.lateClose.length} late close, ${classes.gth.length} GTH, ${classes.curb.length} Curb.`);

  try {
    const { onlyCboe, onlyNyse } = compareWithNyse(classes.lateClose, await fetchText(NYSE_ARCO_URL));
    if (onlyCboe.length === 0 && onlyNyse.length === 0) console.log("NYSE Arca Options' 4:15 p.m. late-close list agrees.");
    else {
      console.log("NYSE Arca Options' 4:15 p.m. late-close list differs. Check which exchange is right:");
      if (onlyCboe.length > 0) console.log(`  only in Cboe's file: ${onlyCboe.join(", ")}`);
      if (onlyNyse.length > 0) console.log(`  only in NYSE's file: ${onlyNyse.join(", ")}`);
    }
  } catch (err) {
    console.warn(`Could not cross-check against NYSE (${NYSE_ARCO_URL}): ${err instanceof Error ? err.message : err}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
