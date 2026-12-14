// House Clerk disclosures — fetch + parse Periodic Transaction Reports (PTRs).
// Free, no key: the Clerk of the House publishes a bulk, tab-delimited index
// of every financial disclosure filed each year, and each individual filing's
// own PDF for the per-transaction detail (the index itself has no transaction
// detail — ticker, trade date, buy/sell, amount range all live inside the
// filing). Modeled on secedgar.ts's shape (plain async function, no key,
// concurrency-limited fetches of a government portal).
import yauzl from "yauzl";
import pdfParse from "pdf-parse/lib/pdf-parse.js";
import { mapWithConcurrency } from "../concurrency.js";
import { envString } from "../env.js";

const BASE_URL = "https://disclosures-clerk.house.gov/public_disc";
export const HOUSE_UA = `ElDorado ${envString("HOUSE_CLERK_CONTACT") ?? "admin@example.com"}`;
const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;
// Bounds how many of a single year's e-filed PTRs get their PDF fetched from
// disclosures-clerk.house.gov at once, mirroring SEC_FETCH_CONCURRENCY in
// secedgar.ts — a polite cap, not a documented rate limit from the House.
const HOUSE_CLERK_FETCH_CONCURRENCY = Number(process.env.HOUSE_CLERK_FETCH_CONCURRENCY) || 5;

export type IndexRow = {
  prefix: string;
  last: string;
  first: string;
  suffix: string;
  filingType: string;
  stateDst: string;
  year: string;
  filingDate: string; // as filed, M/D/YYYY — the *disclosure* date, not any transaction date
  docId: string;
};

const PTR_FILING_TYPE = "P";

/** Parses the House Clerk's tab-delimited bulk index (e.g. `2024FD.txt`) and
 * filters it down to Periodic Transaction Reports (FilingType=P) — the only
 * filing type that discloses individual trades. Annual financial disclosures
 * and other filing types are out of scope for this scanner. */
export function parseIndexText(indexText: string): IndexRow[] {
  const lines = indexText.split("\n").map((l) => l.replace(/\r$/, ""));
  const [, ...dataLines] = lines; // first line is the column header
  const rows: IndexRow[] = [];
  for (const line of dataLines) {
    if (!line) continue;
    const cols = line.split("\t");
    if (cols.length < 9) continue;
    const [prefix, last, first, suffix, filingType, stateDst, year, filingDate, docId] = cols;
    if (filingType !== PTR_FILING_TYPE) continue;
    rows.push({ prefix, last, first, suffix, filingType, stateDst, year, filingDate, docId });
  }
  return rows;
}

/** E-filed PTRs get an 8-digit DocID starting with "2" and have a real text
 * layer in their PDF. Older paper filings get a 7-digit DocID and are scanned
 * images with no text layer — those are never fetched for per-transaction
 * detail (see houseTrades below); this is a pure classification on the DocID
 * shape alone, verified directly against a real year's index. */
export function isEFiledDocId(docId: string): boolean {
  return /^2\d{7}$/.test(docId);
}

export type OwnerCode = "SP" | "JT" | "DC" | null;

export type RawPtrRow = {
  owner: OwnerCode;
  asset: string;
  ticker: string | null;
  txType: string;
  txDate: string;
  notifyDate: string;
  amountLabel: string;
};

// Anchors one transaction row's tail: the PTR form always prints the asset
// type code in brackets (e.g. "[ST]") right after the asset description,
// followed by the transaction type (P / S / S (partial) / E), the trade date,
// the notification date, and the disclosed amount range (or an open-ended
// "Over $X" / "Spouse/DC Over $X" bracket). This is a far more reliable
// boundary than guessing where free-text asset descriptions end.
const DETAIL_RE =
  /\[([A-Za-z]{1,3})\]\s*(P\s*\(partial\)|S\s*\(partial\)|P|S|E)\s*(\d{2}\/\d{2}\/\d{4})\s*(\d{2}\/\d{2}\/\d{4})\s*((?:Spouse\/DC\s+)?(?:Over\s+)?\$[\d,]+(?:\s*-\s*\$[\d,]+)?)/;

const OWNER_START_RE = /^(SP|JT|DC)\t(.*)$/;

/** Parses one filing's extracted PDF text into raw per-transaction rows.
 *
 * The real form renders as a table whose columns line up via horizontal
 * whitespace gaps; this module's PDF text extraction (see extractPdfPageText)
 * turns a genuine column gap into a literal tab, while a cell that merely
 * *wraps* onto a second physical line (a long asset name, a wide amount
 * range) gets no tab at all. That difference is what lets this function
 * reassemble a wrapped row without misreading where one logical row ends and
 * the next begins — validated against real multi-transaction, multi-page PTR
 * filings, including ones with no Owner value at all (self-owned) sitting
 * right after a page-break repeat of the table header.
 */
export function extractPtrRowsFromPageText(pageText: string): RawPtrRow[] {
  const cleaned = pageText.replace(/\u0000/g, "");
  // The banner, filer-info block, and table header are boilerplate that
  // always ends in the literal "$200?" (the last header cell) — stripping up
  // through it removes all of that in one pass, on every page.
  const withoutHeaderBlocks = cleaned.replace(/[\s\S]*?\$200\?/g, "");
  const lines = withoutHeaderBlocks.split("\n").filter((l) => !l.includes(":"));

  const rows: RawPtrRow[] = [];
  let owner: OwnerCode = null;
  let buffer = "";

  for (const rawLine of lines) {
    let line = rawLine;
    if (buffer === "") {
      const ownerMatch = line.match(OWNER_START_RE);
      if (ownerMatch) {
        owner = ownerMatch[1] as OwnerCode;
        line = ownerMatch[2];
      } else {
        owner = null;
      }
    }
    buffer = buffer ? `${buffer} ${line}` : line;

    const detail = buffer.match(DETAIL_RE);
    const trimmedBuffer = buffer.replace(/\s+$/, "");
    // Only accept the match once it reaches the end of the buffered text —
    // an amount range that wraps ("$50,001 -\n$100,000") otherwise matches
    // prematurely on just the low bound, before its continuation line has
    // been appended.
    if (detail && detail.index !== undefined && detail.index + detail[0].length >= trimmedBuffer.length) {
      const assetRaw = buffer
        .slice(0, detail.index)
        .replace(/\t/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      const { asset, ticker } = splitTickerFromAsset(assetRaw);
      rows.push({
        owner,
        asset,
        ticker,
        txType: detail[2].trim(),
        txDate: detail[3],
        notifyDate: detail[4],
        amountLabel: detail[5],
      });
      buffer = "";
      owner = null;
    }
  }
  return rows;
}

// Only trust a trailing "(...)" group as the filer-provided ticker when its
// contents look exactly like a ticker (1-6 uppercase letters, optional single
// ".CLASS" suffix e.g. "BRK.A") — asset descriptions legitimately use
// trailing parens for other things (e.g. "Tresury Bill (3-Month, Matures
// 10/10/2024)"), and this module never fuzzy-matches a company name to a
// ticker.
const TICKER_SHAPE_RE = /^[A-Z]{1,6}(\.[A-Z])?$/;

function splitTickerFromAsset(rawAsset: string): { asset: string; ticker: string | null } {
  const match = rawAsset.match(/\(([^()]*)\)\s*$/);
  if (match && TICKER_SHAPE_RE.test(match[1])) {
    return { asset: rawAsset.slice(0, match.index).trim(), ticker: match[1] };
  }
  return { asset: rawAsset, ticker: null };
}

export type OwnerType = "self" | "spouse" | "dependent-child";

/** SP (spouse) and DC (dependent child) map directly. JT (joint — typically
 * the member and spouse together) and a blank owner (the filer themselves)
 * both map to "self": the shared output contract has no "joint" bucket, and
 * the member is always one of the joint owners. */
export function mapOwnerCode(code: OwnerCode): OwnerType {
  if (code === "SP") return "spouse";
  if (code === "DC") return "dependent-child";
  return "self";
}

export type TransactionType = "buy" | "sell" | "exchange";

/** Maps the PTR form's transaction-type code to the shared contract's enum.
 * A partial sale is still a sell for this purpose — the contract has no
 * separate "partial" bucket. Returns null (rather than guessing) for a code
 * this module doesn't recognize. */
export function mapTransactionTypeCode(code: string): TransactionType | null {
  const normalized = code.replace(/\s*\(partial\)/i, "").trim().toUpperCase();
  if (normalized === "P") return "buy";
  if (normalized === "S") return "sell";
  if (normalized === "E") return "exchange";
  return null;
}

function toAmount(digits: string): number {
  return Number(digits.replace(/,/g, ""));
}

/** Parses the verbatim disclosed amount-range label into numeric bounds.
 * Most labels are a closed "$low - $high" bracket. The STOCK Act's largest
 * bracket, and the special spouse/dependent-child bracket, are open-ended
 * ("Over $X" / "Spouse/DC Over $X") — those have no disclosed upper bound,
 * so `high` is null rather than a fabricated number. */
export function parseAmountRangeLabel(label: string): { low: number | null; high: number | null } {
  const withoutSpouseDcPrefix = label.replace(/^Spouse\/DC\s+/, "");
  const rangeMatch = withoutSpouseDcPrefix.match(/\$([\d,]+)\s*-\s*\$([\d,]+)/);
  if (rangeMatch) return { low: toAmount(rangeMatch[1]), high: toAmount(rangeMatch[2]) };
  const overMatch = withoutSpouseDcPrefix.match(/Over\s+\$([\d,]+)/);
  if (overMatch) return { low: toAmount(overMatch[1]), high: null };
  return { low: null, high: null };
}

/** Converts an M/D/YYYY or MM/DD/YYYY date (as both the bulk index's
 * FilingDate and the PDF body's per-transaction dates are formatted) to
 * ISO 8601 (YYYY-MM-DD). */
export function toIsoDate(mdY: string): string {
  const [m, d, y] = mdY.split("/");
  return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
}

// Shared output contract with the sibling Senate scanner (eodgooch/OpenTerminal#110) — kept here
// as this module's own copy per eodgooch/OpenTerminal#109's instructions (some duplication is
// fine; eodgooch/OpenTerminal#111 reconciles both scanners' copies into one shared module).
//
// Deviation from the contract as given in the ticket: `transactionType`,
// `transactionDate`, `amountRangeLow`, and `amountRangeHigh` are nullable
// here. A scanned paper filing (no text layer, not OCR'd) genuinely has no
// knowable transaction detail — the ticket's own acceptance criteria call
// for "all other fields null/empty" on those records — and a non-nullable
// TransactionType/number can't honestly represent "unknown". `parseable`
// is the discriminant: these four are always populated when it's true, and
// null when it's false. `ticker` was already nullable in the given
// contract; `assetDescription` and `amountRangeLabel` use "" for the same
// "unknown" case, since they're already typed as plain (non-null) strings.
export type NormalizedCongressTrade = {
  chamber: "house" | "senate";
  memberName: string;
  ownerType: OwnerType;
  ticker: string | null;
  assetDescription: string;
  transactionType: TransactionType | null;
  transactionDate: string | null;
  disclosureDate: string;
  amountRangeLow: number | null;
  amountRangeHigh: number | null;
  amountRangeLabel: string;
  sourceUrl: string;
  parseable: boolean;
};

function memberName(row: IndexRow): string {
  return [row.prefix, row.first, row.last, row.suffix].filter((part) => part && part.trim()).join(" ");
}

function sourceUrlFor(year: number, docId: string): string {
  return `${BASE_URL}/ptr-pdfs/${year}/${docId}.pdf`;
}

async function fetchWithTimeout(url: string, headers: Record<string, string>): Promise<Response> {
  return fetch(url, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }) as unknown as Promise<Response>;
}

/** Fetches the House Clerk's bulk disclosure ZIP for a year and returns the
 * decoded text of the one entry we need: `{year}FD.txt`, the tab-delimited
 * index of every filing. (The ZIP also contains an XML copy of the same
 * index — the txt file is simpler to parse and carries the same fields.) */
async function fetchYearIndexText(year: number): Promise<string> {
  const res = await fetchWithTimeout(`${BASE_URL}/financial-pdfs/${year}FD.ZIP`, { "User-Agent": HOUSE_UA });
  if (!res.ok) throw new Error(`house clerk ${res.status} for ${year}FD.ZIP`);
  const zipBuffer = Buffer.from(await res.arrayBuffer());
  return extractZipEntryText(zipBuffer, `${year}FD.txt`);
}

function extractZipEntryText(zipBuffer: Buffer, entryName: string): Promise<string> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, (err, zipfile) => {
      if (err) return reject(err);
      let found = false;
      zipfile.on("entry", (entry) => {
        if (entry.fileName !== entryName) return;
        found = true;
        zipfile.openReadStream(entry, (openErr, stream) => {
          if (openErr) return reject(openErr);
          const chunks: Buffer[] = [];
          stream.on("data", (chunk) => chunks.push(chunk));
          stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
          stream.on("error", reject);
        });
      });
      zipfile.on("end", () => {
        if (!found) reject(new Error(`entry ${entryName} not found in zip`));
      });
      zipfile.on("error", reject);
    });
  });
}

// Reflows a PDF page's text so that a genuine horizontal gap between two
// text items on the same line (a real column boundary, e.g. Owner -> Asset)
// becomes a tab, while a cell that merely wraps onto its own line stays
// tab-free — see extractPtrRowsFromPageText for why that distinction matters.
const COLUMN_GAP_THRESHOLD = 4; // points

function layoutAwarePageRender(pageData: {
  getTextContent: (opts: unknown) => Promise<{ items: Array<{ str: string; transform: number[]; width: number }> }>;
}): Promise<string> {
  return pageData.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false }).then((textContent) => {
    let lastY: number | null = null;
    let lastEndX: number | null = null;
    let text = "";
    for (const item of textContent.items) {
      const y = item.transform[5];
      const x = item.transform[4];
      if (lastY === null || Math.abs(y - lastY) > 2) {
        text += (text ? "\n" : "") + item.str;
      } else {
        const gap = x - (lastEndX ?? x);
        text += (gap > COLUMN_GAP_THRESHOLD ? "\t" : "") + item.str;
      }
      lastY = y;
      lastEndX = x + item.width;
    }
    return text;
  });
}

/** Extracts a PTR PDF's text layer, laid out so columns survive as tabs. */
async function extractPdfPageText(pdfBuffer: Buffer): Promise<string> {
  const result = await pdfParse(pdfBuffer, { pagerender: layoutAwarePageRender });
  return result.text;
}

function buildUnparseableTrade(row: IndexRow, year: number): NormalizedCongressTrade {
  return {
    chamber: "house",
    memberName: memberName(row),
    // Owner is unknown for a filing we can't read at all; "self" is a
    // placeholder (the contract's OwnerType has no "unknown" value) — use
    // `parseable: false` to detect this rather than trusting ownerType here.
    ownerType: "self",
    ticker: null,
    assetDescription: "",
    transactionType: null,
    transactionDate: null,
    disclosureDate: toIsoDate(row.filingDate),
    amountRangeLow: null,
    amountRangeHigh: null,
    amountRangeLabel: "",
    sourceUrl: sourceUrlFor(year, row.docId),
    parseable: false,
  };
}

function buildParsedTrade(row: IndexRow, year: number, raw: RawPtrRow): NormalizedCongressTrade {
  const { low, high } = parseAmountRangeLabel(raw.amountLabel);
  return {
    chamber: "house",
    memberName: memberName(row),
    ownerType: mapOwnerCode(raw.owner),
    ticker: raw.ticker,
    assetDescription: raw.asset,
    transactionType: mapTransactionTypeCode(raw.txType),
    transactionDate: toIsoDate(raw.txDate),
    disclosureDate: toIsoDate(row.filingDate),
    amountRangeLow: low,
    amountRangeHigh: high,
    amountRangeLabel: raw.amountLabel,
    sourceUrl: sourceUrlFor(year, row.docId),
    parseable: true,
  };
}

async function tradesForFiling(row: IndexRow, year: number): Promise<NormalizedCongressTrade[]> {
  if (!isEFiledDocId(row.docId)) {
    // Older paper filing: scanned image, no text layer, not OCR'd (per the
    // ticket) — surface it as "filing exists, couldn't be parsed" rather
    // than silently dropping it, with no network fetch at all.
    return [buildUnparseableTrade(row, year)];
  }
  try {
    const res = await fetchWithTimeout(sourceUrlFor(year, row.docId), { "User-Agent": HOUSE_UA });
    if (!res.ok) throw new Error(`house clerk ${res.status} for ${row.docId}.pdf`);
    const pdfBuffer = Buffer.from(await res.arrayBuffer());
    const pageText = await extractPdfPageText(pdfBuffer);
    const rawRows = extractPtrRowsFromPageText(pageText);
    if (rawRows.length === 0) return [buildUnparseableTrade(row, year)];
    return rawRows.map((raw) => buildParsedTrade(row, year, raw));
  } catch (err) {
    // A fetch/parse failure on a filing that was expected to be e-filed
    // (network error, unexpected PDF shape, etc.) still surfaces as
    // "filing exists, couldn't be parsed" instead of failing the whole batch
    // — but it's logged first, since this path also catches genuine bugs in
    // this module's own parsing (e.g. a PTR layout extractPtrRowsFromPageText
    // doesn't handle), which would otherwise look identical to a routine
    // scanned-paper-filing miss.
    console.warn(`[houseClerk] failed to parse e-filed PTR ${row.docId} (${year}), marking unparseable:`, err);
    return [buildUnparseableTrade(row, year)];
  }
}

/** Given a year, fetches the House Clerk's bulk disclosure index, filters it
 * to Periodic Transaction Reports, and returns normalized trades — one per
 * disclosed transaction for e-filed PTRs (parsed from the filing's own PDF),
 * or one flagged-unparseable record per older paper filing. */
export async function houseTrades(year: number): Promise<NormalizedCongressTrade[]> {
  const indexText = await fetchYearIndexText(year);
  const rows = parseIndexText(indexText);
  const perFiling = await mapWithConcurrency(rows, HOUSE_CLERK_FETCH_CONCURRENCY, (row) => tradesForFiling(row, year));
  return perFiling.flat();
}
