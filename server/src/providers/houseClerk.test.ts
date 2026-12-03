import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ZipFile } from "yazl";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractPtrRowsFromPageText,
  houseTrades,
  isEFiledDocId,
  mapOwnerCode,
  mapTransactionTypeCode,
  parseAmountRangeLabel,
  parseIndexText,
  toIsoDate,
} from "./houseClerk.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, "__fixtures__", "house");

describe("parseIndexText", () => {
  it("filters the bulk index down to Periodic Transaction Reports (FilingType=P)", () => {
    const indexText =
      "Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID\r\n" +
      "Hon.\tAllen\tRichard W.\t\tP\tGA12\t2024\t1/11/2024\t20024277\r\n" +
      "\tAbel\tWilliam\t\tC\tTX31\t2024\t5/12/2024\t10060658\r\n";

    const rows = parseIndexText(indexText);

    expect(rows).toEqual([
      {
        prefix: "Hon.",
        last: "Allen",
        first: "Richard W.",
        suffix: "",
        filingType: "P",
        stateDst: "GA12",
        year: "2024",
        filingDate: "1/11/2024",
        docId: "20024277",
      },
    ]);
  });
});

describe("isEFiledDocId", () => {
  it("treats 8-digit DocIDs starting with 2 as e-filed (text layer, parseable)", () => {
    expect(isEFiledDocId("20024277")).toBe(true);
  });

  it("treats 7-digit DocIDs as older scanned paper filings (no text layer)", () => {
    expect(isEFiledDocId("8220118")).toBe(false);
  });

  it("treats other 8-digit DocIDs not starting with 2 as not e-filed", () => {
    expect(isEFiledDocId("10060658")).toBe(false);
  });
});

// Fixture text below mirrors the layout-aware text this module's PDF
// extraction actually produces (verified against real House Clerk PTR PDFs
// via pdf-parse with a custom pagerender): the Owner/Asset/Type/Date/
// Notification/Amount columns are TAB-separated when a real horizontal gap
// exists between them in the original PDF, wrapped cells spill onto their
// own line with no tab, and the table header/banner always ends in "$200?".
const HEADER_BLOCK =
  "\n\nP        T           R     \n" +
  "Clerk of the House of Representatives • Legislative Resource Center • 135 Cannon Building • Washington, DC 20515\n" +
  "F     I          \n" +
  "Name:\tHon. Richard W. Allen\n" +
  "Status:\tMember\n" +
  "State/District:\tGA12\n" +
  "T           \n" +
  "ID\tOwner\tAsset\tTransaction\nType\nDate\tNotification\nDate\nAmount\tCap.\nGains >\n$200?\n";

describe("extractPtrRowsFromPageText", () => {
  it("parses a single-line spouse-owned stock transaction with a resolved ticker", () => {
    const pageText =
      HEADER_BLOCK + "SP\tAlbemarle Corporation (ALB) [ST]\tS\t12/21/2023\t01/08/2024\t$1,001 - $15,000\n" + "F     S     : New\n";

    const rows = extractPtrRowsFromPageText(pageText);

    expect(rows).toEqual([
      {
        owner: "SP",
        asset: "Albemarle Corporation",
        ticker: "ALB",
        txType: "S",
        txDate: "12/21/2023",
        notifyDate: "01/08/2024",
        amountLabel: "$1,001 - $15,000",
      },
    ]);
  });

  it("parses a self-owned, non-equity transaction with no resolvable ticker", () => {
    const pageText =
      HEADER_BLOCK +
      "Tresury Bill (3-Month, Matures\n10/10/2024) [GS]\tP\t07/11/2024\t07/11/2024\t$15,001 -\n$50,000\n" +
      "F     S     : New\n";

    const rows = extractPtrRowsFromPageText(pageText);

    expect(rows).toEqual([
      {
        owner: null,
        asset: "Tresury Bill (3-Month, Matures 10/10/2024)",
        ticker: null,
        txType: "P",
        txDate: "07/11/2024",
        notifyDate: "07/11/2024",
        amountLabel: "$15,001 - $50,000",
      },
    ]);
  });

  it("parses a dependent-child-owned stock transaction", () => {
    const pageText =
      HEADER_BLOCK + "DC\tExample Corp (EX) [ST]\tP\t03/01/2024\t03/05/2024\t$1,001 - $15,000\n" + "F     S     : New\n";

    const rows = extractPtrRowsFromPageText(pageText);

    expect(rows).toEqual([
      {
        owner: "DC",
        asset: "Example Corp",
        ticker: "EX",
        txType: "P",
        txDate: "03/01/2024",
        notifyDate: "03/05/2024",
        amountLabel: "$1,001 - $15,000",
      },
    ]);
  });

  it("joins a wrapped asset name and a wrapped amount range across their continuation lines", () => {
    const pageText =
      HEADER_BLOCK +
      "SP\tCharles Schwab Corporation (SCHW)\n[ST]\tP\t12/14/2023\t01/08/2024\t$50,001 -\n$100,000\n" +
      "F     S     : New\n";

    const rows = extractPtrRowsFromPageText(pageText);

    expect(rows).toEqual([
      {
        owner: "SP",
        asset: "Charles Schwab Corporation",
        ticker: "SCHW",
        txType: "P",
        txDate: "12/14/2023",
        notifyDate: "01/08/2024",
        amountLabel: "$50,001 - $100,000",
      },
    ]);
  });

  it("parses multiple transaction rows from one filing", () => {
    const pageText =
      HEADER_BLOCK +
      "SP\tAlbemarle Corporation (ALB) [ST]\tS\t12/21/2023\t01/08/2024\t$1,001 - $15,000\n" +
      "F     S     : New\n" +
      "SP\tNextEra Energy, Inc. (NEE) [ST]\tS\t12/21/2023\t01/08/2024\t$15,001 -\n$50,000\n" +
      "F     S     : New\n";

    const rows = extractPtrRowsFromPageText(pageText);

    expect(rows).toHaveLength(2);
    expect(rows[0].ticker).toBe("ALB");
    expect(rows[1].ticker).toBe("NEE");
    expect(rows[1].amountLabel).toBe("$15,001 - $50,000");
  });
});

describe("mapOwnerCode", () => {
  it("maps SP to spouse", () => {
    expect(mapOwnerCode("SP")).toBe("spouse");
  });

  it("maps DC to dependent-child", () => {
    expect(mapOwnerCode("DC")).toBe("dependent-child");
  });

  it("maps a blank owner (the filer themselves) to self", () => {
    expect(mapOwnerCode(null)).toBe("self");
  });

  it("maps JT (joint ownership) to self, since the shared contract has no joint bucket", () => {
    expect(mapOwnerCode("JT")).toBe("self");
  });
});

describe("mapTransactionTypeCode", () => {
  it("maps P to buy", () => {
    expect(mapTransactionTypeCode("P")).toBe("buy");
  });

  it("maps S to sell", () => {
    expect(mapTransactionTypeCode("S")).toBe("sell");
  });

  it("maps a partial sale to sell", () => {
    expect(mapTransactionTypeCode("S (partial)")).toBe("sell");
  });

  it("maps E to exchange", () => {
    expect(mapTransactionTypeCode("E")).toBe("exchange");
  });

  it("returns null for an unrecognized code rather than guessing", () => {
    expect(mapTransactionTypeCode("?")).toBe(null);
  });
});

describe("parseAmountRangeLabel", () => {
  it("parses a standard bracketed range", () => {
    expect(parseAmountRangeLabel("$1,001 - $15,000")).toEqual({ low: 1001, high: 15000 });
  });

  it("parses a range with seven-figure amounts", () => {
    expect(parseAmountRangeLabel("$500,001 - $1,000,000")).toEqual({ low: 500001, high: 1000000 });
  });

  it("parses an open-ended 'Over $X' bracket with no disclosed upper bound", () => {
    expect(parseAmountRangeLabel("Over $50,000,000")).toEqual({ low: 50000000, high: null });
  });

  it("parses the open-ended Spouse/DC bracket", () => {
    expect(parseAmountRangeLabel("Spouse/DC Over $1,000,000")).toEqual({ low: 1000000, high: null });
  });
});

describe("toIsoDate", () => {
  it("converts an M/D/YYYY filing date to ISO", () => {
    expect(toIsoDate("1/11/2024")).toBe("2024-01-11");
  });

  it("converts an MM/DD/YYYY transaction date to ISO", () => {
    expect(toIsoDate("12/21/2023")).toBe("2023-12-21");
  });
});

/** Builds a real ZIP buffer (as yauzl/the real House Clerk ZIP both expect)
 * containing a single entry, so the orchestration test below exercises real
 * unzip code rather than a mocked-away shortcut. */
function buildZipBuffer(entryName: string, contents: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on("data", (chunk: Buffer) => chunks.push(chunk));
    zip.outputStream.on("end", () => resolve(Buffer.concat(chunks)));
    zip.outputStream.on("error", reject);
    zip.addBuffer(Buffer.from(contents, "utf8"), entryName);
    zip.end();
  });
}

const ALLEN_PDF = fs.readFileSync(path.join(FIXTURES_DIR, "20024277-allen-spouse-stock.pdf"));
const YAKYM_PDF = fs.readFileSync(path.join(FIXTURES_DIR, "20025448-yakym-treasury-bill.pdf"));

const TEST_YEAR = 2024;
const INDEX_TEXT =
  "Prefix\tLast\tFirst\tSuffix\tFilingType\tStateDst\tYear\tFilingDate\tDocID\r\n" +
  "Hon.\tAllen\tRichard W.\t\tP\tGA12\t2024\t1/11/2024\t20024277\r\n" +
  "Hon.\tYakym III\tRudy\t\tP\tIN02\t2024\t7/11/2024\t20025448\r\n" +
  "Hon.\tDonalds\tByron\t\tP\tFL19\t2024\t11/8/2024\t8220682\r\n" +
  "\tAbel\tWilliam\t\tC\tTX31\t2024\t5/12/2024\t10060658\r\n";

function mockHouseClerkFetch(zipBuffer: Buffer) {
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith(`${TEST_YEAR}FD.ZIP`)) {
      return { ok: true, status: 200, arrayBuffer: async () => zipBuffer.buffer.slice(zipBuffer.byteOffset, zipBuffer.byteOffset + zipBuffer.byteLength) };
    }
    if (url.endsWith("/20024277.pdf")) {
      return { ok: true, status: 200, arrayBuffer: async () => ALLEN_PDF.buffer.slice(ALLEN_PDF.byteOffset, ALLEN_PDF.byteOffset + ALLEN_PDF.byteLength) };
    }
    if (url.endsWith("/20025448.pdf")) {
      return { ok: true, status: 200, arrayBuffer: async () => YAKYM_PDF.buffer.slice(YAKYM_PDF.byteOffset, YAKYM_PDF.byteOffset + YAKYM_PDF.byteLength) };
    }
    throw new Error(`unexpected fetch in test: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("houseTrades", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns normalized trades for e-filed PTRs and a flagged-unparseable record for a paper filing, skipping non-PTR filings", async () => {
    const zipBuffer = await buildZipBuffer(`${TEST_YEAR}FD.txt`, INDEX_TEXT);
    const fetchMock = mockHouseClerkFetch(zipBuffer);

    const trades = await houseTrades(TEST_YEAR);

    // Allen's filing has 4 real transaction rows (2x ALB, SCHW, NEE); Yakym's
    // has 1 (the Treasury Bill); Donalds' paper filing contributes exactly
    // one flagged-unparseable record; Abel's annual disclosure (FilingType=C)
    // is not a PTR and contributes nothing.
    expect(trades).toHaveLength(6);
    expect(trades.every((t) => t.chamber === "house")).toBe(true);

    const alb = trades.find((t) => t.ticker === "ALB");
    expect(alb).toMatchObject({
      memberName: "Hon. Richard W. Allen",
      ownerType: "spouse",
      ticker: "ALB",
      transactionType: "sell",
      transactionDate: "2023-12-21",
      disclosureDate: "2024-01-11",
      amountRangeLabel: "$1,001 - $15,000",
      amountRangeLow: 1001,
      amountRangeHigh: 15000,
      sourceUrl: `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${TEST_YEAR}/20024277.pdf`,
      parseable: true,
    });

    const treasuryBill = trades.find((t) => t.assetDescription.includes("Tresury Bill"));
    expect(treasuryBill).toMatchObject({
      memberName: "Hon. Rudy Yakym III",
      ownerType: "self",
      ticker: null,
      transactionType: "buy",
      parseable: true,
    });

    const paper = trades.find((t) => t.memberName === "Hon. Byron Donalds");
    expect(paper).toMatchObject({
      ticker: null,
      assetDescription: "",
      transactionType: null,
      transactionDate: null,
      amountRangeLow: null,
      amountRangeHigh: null,
      amountRangeLabel: "",
      disclosureDate: "2024-11-08",
      sourceUrl: `https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/${TEST_YEAR}/8220682.pdf`,
      parseable: false,
    });

    // The scanned paper filing never gets fetched at all (no OCR, per the
    // ticket) — only the ZIP and the two e-filed PDFs are.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const fetchedUrls = fetchMock.mock.calls.map((c) => c[0]);
    expect(fetchedUrls.some((u) => u.includes("8220682"))).toBe(false);
  });
});
