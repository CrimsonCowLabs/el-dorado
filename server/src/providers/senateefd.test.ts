import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePtrDetailHtml } from "./senateefd.js";

// Fixture HTML below mirrors the real DOM shape of a Senate eFD PTR detail page
// (https://efdsearch.senate.gov/search/view/ptr/<id>/), captured by hand-fetching
// a live filing on 2026-12-02. Names/tickers/amounts are synthetic — this is not
// copied from any real senator's actual disclosure — but the table markup
// (column order, the "--" blank-ticker convention, the nested
// `<div class="text-muted">` comment on bond rows, the "Sale (Full)"/"Sale
// (Partial)" labels) is reproduced verbatim from the live site.
function ptrDetailHtml(rowsHtml: string): string {
  return `
<html>
<body>
    <h2 class="filedReport">
        The Honorable Jane
        Q Example
        (Example, Jane)
    </h2>
    <table class="table table-striped">
        <thead>
            <tr class="header">
                <th scope="col">#</th>
                <th scope="col">Transaction Date</th>
                <th scope="col">Owner</th>
                <th scope="col">Ticker</th>
                <th scope="col">Asset Name</th>
                <th scope="col">Asset Type</th>
                <th scope="col">Type</th>
                <th scope="col">Amount</th>
                <th scope="col">Comment</th>
            </tr>
        </thead>
        <tbody>
            ${rowsHtml}
        </tbody>
    </table>
</body>
</html>`;
}

const META = {
  memberName: "Jane Example",
  sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
  disclosureDate: "2026-11-20",
};

describe("parsePtrDetailHtml", () => {
  it("parses a clean PTR row with a resolved ticker", () => {
    const html = ptrDetailHtml(`
      <tr>
        <td>1</td>
        <td>
          11/09/2026
        </td>
        <td>Self</td>
        <td>
          <a href="https://finance.yahoo.com/quote/ACME" target="_blank">ACME</a>
        </td>
        <td>
          Acme Corporation - Common Stock
        </td>
        <td>Stock</td>
        <td>Purchase</td>
        <td>$1,001 - $15,000</td>
        <td>--</td>
      </tr>
    `);

    const trades = parsePtrDetailHtml(html, META);

    expect(trades).toEqual([
      {
        chamber: "senate",
        memberName: "Jane Example",
        ownerType: "self",
        ticker: "ACME",
        assetDescription: "Acme Corporation - Common Stock",
        transactionType: "buy",
        transactionDate: "2026-11-09",
        disclosureDate: "2026-11-20",
        amountRangeLow: 1001,
        amountRangeHigh: 15000,
        amountRangeLabel: "$1,001 - $15,000",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
        parseable: true,
      },
    ]);
  });

  it("parses a non-equity transaction with a blank ticker as ticker: null, not an error", () => {
    // Municipal bonds (and mutual funds, etc.) have no ticker — the Senate eFD table
    // renders "--" in the Ticker column for these, and carries a nested
    // `<div class="text-muted">` comment with coupon/maturity info in Asset Name.
    const html = ptrDetailHtml(`
      <tr>
        <td>1</td>
        <td>
          10/30/2026
        </td>
        <td>Joint</td>
        <td>
          --
        </td>
        <td>
          Example County Toll Rd Revenue Bond
          <div class="text-muted"><em>Rate/Coupon:</em> 5.0%<br> <em>Matures:</em> 2032-10-01</div>
        </td>
        <td>Municipal Security</td>
        <td>Purchase</td>
        <td>$1,001 - $15,000</td>
        <td>--</td>
      </tr>
    `);

    const trades = parsePtrDetailHtml(html, META);

    expect(trades).toEqual([
      {
        chamber: "senate",
        memberName: "Jane Example",
        ownerType: "self", // "Joint" has no slot in the shared contract; collapsed to "self".
        ticker: null,
        assetDescription: "Example County Toll Rd Revenue Bond",
        transactionType: "buy",
        transactionDate: "2026-10-30",
        disclosureDate: "2026-11-20",
        amountRangeLow: 1001,
        amountRangeHigh: 15000,
        amountRangeLabel: "$1,001 - $15,000",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
        parseable: true,
      },
    ]);
  });

  it("parses a spouse-owned sale and a dependent-child-owned exchange with the right owner types", () => {
    const html = ptrDetailHtml(`
      <tr>
        <td>2</td>
        <td>11/04/2026</td>
        <td>Spouse</td>
        <td><a href="https://finance.yahoo.com/quote/WIDGE" target="_blank">WIDGE</a></td>
        <td>Widget Co - Common Stock</td>
        <td>Stock</td>
        <td>Sale (Partial)</td>
        <td>$50,001 - $100,000</td>
        <td>--</td>
      </tr>
      <tr>
        <td>1</td>
        <td>10/29/2026</td>
        <td>Dependent Child</td>
        <td><a href="https://finance.yahoo.com/quote/GADGT" target="_blank">GADGT</a></td>
        <td>Gadget Inc - Common Stock</td>
        <td>Stock</td>
        <td>Exchange</td>
        <td>$15,001 - $50,000</td>
        <td>--</td>
      </tr>
    `);

    const trades = parsePtrDetailHtml(html, META);

    expect(trades).toEqual([
      {
        chamber: "senate",
        memberName: "Jane Example",
        ownerType: "spouse",
        ticker: "WIDGE",
        assetDescription: "Widget Co - Common Stock",
        transactionType: "sell",
        transactionDate: "2026-11-04",
        disclosureDate: "2026-11-20",
        amountRangeLow: 50001,
        amountRangeHigh: 100000,
        amountRangeLabel: "$50,001 - $100,000",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
        parseable: true,
      },
      {
        chamber: "senate",
        memberName: "Jane Example",
        ownerType: "dependent-child",
        ticker: "GADGT",
        assetDescription: "Gadget Inc - Common Stock",
        transactionType: "exchange",
        transactionDate: "2026-10-29",
        disclosureDate: "2026-11-20",
        amountRangeLow: 15001,
        amountRangeHigh: 50000,
        amountRangeLabel: "$15,001 - $50,000",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
        parseable: true,
      },
    ]);
  });

  it("flags a paper (scanned-image) filing with no transactions table as unparseable", () => {
    const html = `<html><body><h2 class="filedReport">The Honorable Jane Example</h2></body></html>`;

    const trades = parsePtrDetailHtml(html, META);

    expect(trades).toEqual([
      {
        chamber: "senate",
        memberName: "Jane Example",
        ownerType: "self",
        ticker: null,
        assetDescription: "",
        transactionType: "sell",
        transactionDate: "2026-11-20",
        disclosureDate: "2026-11-20",
        amountRangeLow: 0,
        amountRangeHigh: 0,
        amountRangeLabel: "",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
        parseable: false,
      },
    ]);
  });

  it("treats an &nbsp;-padded blank ticker cell as ticker: null", () => {
    const html = ptrDetailHtml(`
      <tr>
        <td>1</td><td>11/01/2026</td><td>Self</td>
        <td>&nbsp;--&nbsp;</td>
        <td>Example Municipal Bond</td><td>Municipal Security</td><td>Purchase</td>
        <td>$1,001 - $15,000</td><td>--</td>
      </tr>
    `);

    const [trade] = parsePtrDetailHtml(html, META);

    expect(trade.ticker).toBeNull();
  });

  it("flags a row with an unrecognized amount-range format as unparseable, without zeroing out the rest of the row", () => {
    const html = ptrDetailHtml(`
      <tr>
        <td>1</td><td>11/01/2026</td><td>Self</td>
        <td><a href="https://finance.yahoo.com/quote/ACME" target="_blank">ACME</a></td>
        <td>Acme Corporation - Common Stock</td><td>Stock</td><td>Purchase</td>
        <td>$1,001&#8211;$15,000</td>
        <td>--</td>
      </tr>
    `);

    const [trade] = parsePtrDetailHtml(html, META);

    expect(trade.parseable).toBe(false);
    expect(trade.ticker).toBe("ACME");
    expect(trade.assetDescription).toBe("Acme Corporation - Common Stock");
    expect(trade.amountRangeLow).toBe(0);
    expect(trade.amountRangeHigh).toBe(0);
  });

  it("flags a row with an unparseable transaction date as unparseable, and still parses sibling rows", () => {
    const html = ptrDetailHtml(`
      <tr>
        <td>2</td><td>not-a-date</td><td>Self</td>
        <td><a href="https://finance.yahoo.com/quote/ACME" target="_blank">ACME</a></td>
        <td>Acme Corporation - Common Stock</td><td>Stock</td><td>Purchase</td>
        <td>$1,001 - $15,000</td><td>--</td>
      </tr>
      <tr>
        <td>1</td><td>11/01/2026</td><td>Self</td>
        <td><a href="https://finance.yahoo.com/quote/WIDGE" target="_blank">WIDGE</a></td>
        <td>Widget Co - Common Stock</td><td>Stock</td><td>Sale (Full)</td>
        <td>$1,001 - $15,000</td><td>--</td>
      </tr>
    `);

    const trades = parsePtrDetailHtml(html, META);

    expect(trades).toHaveLength(2);
    expect(trades[0].parseable).toBe(false);
    expect(trades[0].ticker).toBe("ACME");
    expect(trades[1]).toEqual({
      chamber: "senate",
      memberName: "Jane Example",
      ownerType: "self",
      ticker: "WIDGE",
      assetDescription: "Widget Co - Common Stock",
      transactionType: "sell",
      transactionDate: "2026-11-01",
      disclosureDate: "2026-11-20",
      amountRangeLow: 1001,
      amountRangeHigh: 15000,
      amountRangeLabel: "$1,001 - $15,000",
      sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/fixture-id/",
      parseable: true,
    });
  });
});

describe("fetchRecentSenatePtrTrades", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const DISCLAIMER_HTML = `
    <form action="" method="POST" id="agreement_form">
      <input type="checkbox" id="agree_statement" value="1" name="prohibition_agreement" />
      <input type="hidden" name="csrfmiddlewaretoken" value="test-form-token">
    </form>`;

  function detailHtml(rowsHtml: string): string {
    return `<html><body><table class="table table-striped"><tbody>${rowsHtml}</tbody></table></body></html>`;
  }

  const ROW_A = `
    <tr>
      <td>1</td><td>11/09/2026</td><td>Self</td>
      <td><a href="https://finance.yahoo.com/quote/ACME" target="_blank">ACME</a></td>
      <td>Acme Corporation - Common Stock</td><td>Stock</td><td>Purchase</td>
      <td>$1,001 - $15,000</td><td>--</td>
    </tr>`;
  const ROW_B = `
    <tr>
      <td>1</td><td>10/01/2026</td><td>Spouse</td>
      <td><a href="https://finance.yahoo.com/quote/WIDGE" target="_blank">WIDGE</a></td>
      <td>Widget Co - Common Stock</td><td>Stock</td><td>Sale (Full)</td>
      <td>$15,001 - $50,000</td><td>--</td>
    </tr>`;

  /** Builds a fetch mock that plays the full session handshake + listing + detail-page
   * flow this module drives against efdsearch.senate.gov, keyed by URL/method. */
  function mockEfdFetch() {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });

      if (url.endsWith("/search/home/") && (!init || init.method === undefined)) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => ["csrftoken=test-cookie-token; Path=/"] },
          text: async () => DISCLAIMER_HTML,
        } as unknown as Response;
      }

      if (url.endsWith("/search/home/") && init?.method === "POST") {
        return {
          ok: false,
          status: 302,
          headers: { getSetCookie: () => ["sessionid=test-session-id; HttpOnly"] },
          text: async () => "",
        } as unknown as Response;
      }

      if (url.endsWith("/search/report/data/")) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          json: async () => ({
            draw: 1,
            recordsTotal: 2,
            recordsFiltered: 2,
            data: [
              [
                "Jane",
                "Example",
                "Example, Jane (Senator)",
                '<a href="/search/view/ptr/aaaa1111-0000-0000-0000-000000000001/" target="_blank">Periodic Transaction Report for 11/20/2026</a>',
                "11/20/2026",
              ],
              [
                "John",
                "Doe",
                "Doe, John (Senator)",
                '<a href="/search/view/ptr/bbbb2222-0000-0000-0000-000000000002/" target="_blank">Periodic Transaction Report for 11/18/2026</a>',
                "11/18/2026",
              ],
            ],
            result: "ok",
          }),
        } as unknown as Response;
      }

      if (url.includes("/search/view/ptr/aaaa1111")) {
        return { ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => detailHtml(ROW_A) } as unknown as Response;
      }
      if (url.includes("/search/view/ptr/bbbb2222")) {
        return { ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => detailHtml(ROW_B) } as unknown as Response;
      }

      throw new Error(`unexpected URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return { fetchMock, calls };
  }

  it("establishes a session, lists recent PTRs, and returns their parsed trades", async () => {
    mockEfdFetch();
    const { fetchRecentSenatePtrTrades } = await import("./senateefd.js");

    const trades = await fetchRecentSenatePtrTrades(2);

    expect(trades).toEqual([
      {
        chamber: "senate",
        memberName: "Jane Example",
        ownerType: "self",
        ticker: "ACME",
        assetDescription: "Acme Corporation - Common Stock",
        transactionType: "buy",
        transactionDate: "2026-11-09",
        disclosureDate: "2026-11-20",
        amountRangeLow: 1001,
        amountRangeHigh: 15000,
        amountRangeLabel: "$1,001 - $15,000",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/aaaa1111-0000-0000-0000-000000000001/",
        parseable: true,
      },
      {
        chamber: "senate",
        memberName: "John Doe",
        ownerType: "spouse",
        ticker: "WIDGE",
        assetDescription: "Widget Co - Common Stock",
        transactionType: "sell",
        transactionDate: "2026-10-01",
        disclosureDate: "2026-11-18",
        amountRangeLow: 15001,
        amountRangeHigh: 50000,
        amountRangeLabel: "$15,001 - $50,000",
        sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/bbbb2222-0000-0000-0000-000000000002/",
        parseable: true,
      },
    ]);
  });

  it("sends the CSRF token and session cookie on the listing request after agreeing to the disclaimer", async () => {
    const { calls } = mockEfdFetch();
    const { fetchRecentSenatePtrTrades } = await import("./senateefd.js");

    await fetchRecentSenatePtrTrades(2);

    const listingCall = calls.find((c) => c.url.endsWith("/search/report/data/"));
    expect(listingCall).toBeTruthy();
    const headers = listingCall!.init!.headers as Record<string, string>;
    expect(headers["X-CSRFToken"]).toBe("test-cookie-token");
    expect(headers["Cookie"]).toContain("sessionid=test-session-id");
    expect(headers["Cookie"]).toContain("csrftoken=test-cookie-token");
  });

  it("propagates a clear error when the disclaimer page has no CSRF token to agree with", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => "<html>no form here</html>" } as unknown as Response))
    );
    const { fetchRecentSenatePtrTrades } = await import("./senateefd.js");

    await expect(fetchRecentSenatePtrTrades(2)).rejects.toThrow(/csrf/i);
  });

  it("follows a /search/view/paper/ listing link (an older paper filing) and surfaces it as unparseable, instead of dropping it", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/search/home/") && (!init || init.method === undefined)) {
        return { ok: true, status: 200, headers: { getSetCookie: () => ["csrftoken=test-cookie-token; Path=/"] }, text: async () => DISCLAIMER_HTML } as unknown as Response;
      }
      if (url.endsWith("/search/home/") && init?.method === "POST") {
        return { ok: false, status: 302, headers: { getSetCookie: () => ["sessionid=test-session-id; HttpOnly"] }, text: async () => "" } as unknown as Response;
      }
      if (url.endsWith("/search/report/data/")) {
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          json: async () => ({
            draw: 1,
            recordsTotal: 1,
            recordsFiltered: 1,
            data: [
              [
                "Old",
                "Filer",
                "Filer, Old (Senator)",
                '<a href="/search/view/paper/CCCC3333-0000-0000-0000-000000000003/" target="_blank">Periodic Transaction Report for 08/15/2013</a>',
                "08/15/2013",
              ],
            ],
            result: "ok",
          }),
        } as unknown as Response;
      }
      if (url.includes("/search/view/paper/CCCC3333")) {
        // A paper filing's detail page: no <table> at all, just a scanned-image carousel.
        return { ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => "<html><body><div class=\"carousel\">scanned image</div></body></html>" } as unknown as Response;
      }
      throw new Error(`unexpected URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const { fetchRecentSenatePtrTrades } = await import("./senateefd.js");

    const trades = await fetchRecentSenatePtrTrades(1);

    expect(trades).toEqual([
      expect.objectContaining({
        memberName: "Old Filer",
        sourceUrl: "https://efdsearch.senate.gov/search/view/paper/CCCC3333-0000-0000-0000-000000000003/",
        parseable: false,
      }),
    ]);
  });

  it("dedupes concurrent callers onto a single disclaimer handshake instead of each running their own", async () => {
    const { fetchMock } = mockEfdFetch();
    const { fetchRecentSenatePtrTrades } = await import("./senateefd.js");

    await Promise.all([fetchRecentSenatePtrTrades(2), fetchRecentSenatePtrTrades(2)]);

    const homeGetCalls = fetchMock.mock.calls.filter(([url, init]) => url.endsWith("/search/home/") && (!init || init.method === undefined));
    const homePostCalls = fetchMock.mock.calls.filter(([url, init]) => url.endsWith("/search/home/") && init?.method === "POST");
    expect(homeGetCalls).toHaveLength(1);
    expect(homePostCalls).toHaveLength(1);
  });

  it("retries once with a fresh session when the portal responds 403 to a cached (but server-revoked) session", async () => {
    let listingAttempts = 0;
    let handshakes = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/search/home/") && (!init || init.method === undefined)) {
        handshakes++;
        return { ok: true, status: 200, headers: { getSetCookie: () => [`csrftoken=cookie-token-${handshakes}; Path=/`] }, text: async () => DISCLAIMER_HTML } as unknown as Response;
      }
      if (url.endsWith("/search/home/") && init?.method === "POST") {
        return { ok: false, status: 302, headers: { getSetCookie: () => [`sessionid=session-${handshakes}; HttpOnly`] }, text: async () => "" } as unknown as Response;
      }
      if (url.endsWith("/search/report/data/")) {
        listingAttempts++;
        if (listingAttempts === 1) {
          // First (cached) session has been revoked server-side — simulate the 403.
          return { ok: false, status: 403, headers: { getSetCookie: () => [] }, text: async () => "" } as unknown as Response;
        }
        return { ok: true, status: 200, headers: { getSetCookie: () => [] }, json: async () => ({ draw: 1, recordsTotal: 0, recordsFiltered: 0, data: [], result: "ok" }) } as unknown as Response;
      }
      throw new Error(`unexpected URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const { fetchRecentSenatePtrTrades } = await import("./senateefd.js");

    const trades = await fetchRecentSenatePtrTrades(2);

    expect(trades).toEqual([]);
    expect(listingAttempts).toBe(2);
    expect(handshakes).toBe(2); // one for the initial (soon-to-be-revoked) session, one fresh retry
  });
});

describe("fetchSenatePtrTradesSince", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const DISCLAIMER_HTML = `
    <form action="" method="POST" id="agreement_form">
      <input type="checkbox" id="agree_statement" value="1" name="prohibition_agreement" />
      <input type="hidden" name="csrfmiddlewaretoken" value="test-form-token">
    </form>`;

  function detailHtml(rowsHtml: string): string {
    return `<html><body><table class="table table-striped"><tbody>${rowsHtml}</tbody></table></body></html>`;
  }

  const ROW = `
    <tr>
      <td>1</td><td>11/09/2026</td><td>Self</td>
      <td><a href="https://finance.yahoo.com/quote/ACME" target="_blank">ACME</a></td>
      <td>Acme Corporation - Common Stock</td><td>Stock</td><td>Purchase</td>
      <td>$1,001 - $15,000</td><td>--</td>
    </tr>`;

  function listingRow(id: string, disclosureDateMMDDYYYY: string) {
    return [
      "Jane",
      "Example",
      "Example, Jane (Senator)",
      `<a href="/search/view/ptr/${id}/" target="_blank">Periodic Transaction Report for ${disclosureDateMMDDYYYY}</a>`,
      disclosureDateMMDDYYYY,
    ];
  }

  // A row whose disclosure-date cell doesn't parse as a date — listPtrsPage drops rows
  // like this (see its own try/catch), so a page containing one has fewer *parsed*
  // entries than raw rows returned.
  function malformedListingRow(id: string) {
    return [
      "Mal",
      "Formed",
      "Formed, Mal (Senator)",
      `<a href="/search/view/ptr/${id}/" target="_blank">Periodic Transaction Report</a>`,
      "not-a-date",
    ];
  }

  /** Builds a fetch mock for the session handshake + a listing endpoint whose response
   * depends on the requested `start`/`length` (so pagination can be exercised), plus a
   * single detail-page response shared by every ptr id. Records every listing request's
   * start/length so tests can assert on how many pages were fetched. */
  function mockPagedEfdFetch(pages: Array<Array<unknown[]>>) {
    const listingRequests: Array<{ start: number; length: number }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/search/home/") && (!init || init.method === undefined)) {
        return { ok: true, status: 200, headers: { getSetCookie: () => ["csrftoken=test-cookie-token; Path=/"] }, text: async () => DISCLAIMER_HTML } as unknown as Response;
      }
      if (url.endsWith("/search/home/") && init?.method === "POST") {
        return { ok: false, status: 302, headers: { getSetCookie: () => ["sessionid=test-session-id; HttpOnly"] }, text: async () => "" } as unknown as Response;
      }
      if (url.endsWith("/search/report/data/")) {
        const params = new URLSearchParams(init!.body as string);
        const start = Number(params.get("start"));
        const length = Number(params.get("length"));
        listingRequests.push({ start, length });
        const pageIndex = start / length;
        const data = pages[pageIndex] ?? [];
        return {
          ok: true,
          status: 200,
          headers: { getSetCookie: () => [] },
          json: async () => ({ draw: 1, recordsTotal: data.length, recordsFiltered: data.length, data, result: "ok" }),
        } as unknown as Response;
      }
      if (url.includes("/search/view/ptr/")) {
        return { ok: true, status: 200, headers: { getSetCookie: () => [] }, text: async () => detailHtml(ROW) } as unknown as Response;
      }
      throw new Error(`unexpected URL in test: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    return { listingRequests };
  }

  it("stops paging once a page's rows fall before the cutoff date, keeping only the in-window rows", async () => {
    const { listingRequests } = mockPagedEfdFetch([
      [listingRow("aaaa0000-0000-0000-0000-000000000001", "11/20/2026"), listingRow("bbbb0000-0000-0000-0000-000000000002", "06/01/2024")],
    ]);
    const { fetchSenatePtrTradesSince } = await import("./senateefd.js");

    const trades = await fetchSenatePtrTradesSince("2025-01-01", 2);

    expect(trades).toHaveLength(1);
    expect(trades[0].sourceUrl).toBe("https://efdsearch.senate.gov/search/view/ptr/aaaa0000-0000-0000-0000-000000000001/");
    // A single page already contained a before-cutoff row, so pagination stops there --
    // no second page request.
    expect(listingRequests).toEqual([{ start: 0, length: 2 }]);
  });

  it("pages forward while every row on a page is still within the window, stopping at a short final page", async () => {
    const { listingRequests } = mockPagedEfdFetch([
      [listingRow("aaaa0000-0000-0000-0000-000000000001", "11/20/2026"), listingRow("bbbb0000-0000-0000-0000-000000000002", "11/19/2026")],
      [listingRow("cccc0000-0000-0000-0000-000000000003", "11/18/2026")],
    ]);
    const { fetchSenatePtrTradesSince } = await import("./senateefd.js");

    const trades = await fetchSenatePtrTradesSince("2025-01-01", 2);

    expect(trades).toHaveLength(3);
    expect(listingRequests).toEqual([
      { start: 0, length: 2 },
      { start: 2, length: 2 },
    ]);
  });

  it("stops once the listing is exhausted (an empty page), without erroring", async () => {
    const { listingRequests } = mockPagedEfdFetch([[listingRow("aaaa0000-0000-0000-0000-000000000001", "11/20/2026")]]);
    const { fetchSenatePtrTradesSince } = await import("./senateefd.js");

    const trades = await fetchSenatePtrTradesSince("2025-01-01", 2);

    expect(trades).toHaveLength(1);
    // First page has 1 row (< pageSize of 2) -- treated as the final page, no further request.
    expect(listingRequests).toEqual([{ start: 0, length: 2 }]);
  });

  it("keeps paging past a page that's short only because one of its rows was malformed, not exhausted", async () => {
    // Page 1 returns 2 *raw* rows (a full page), but one is malformed and gets dropped
    // by listPtrsPage -- only 1 *parsed* entry comes back. A naive "entries.length <
    // pageSize" check would mistake that for the final/short page and stop here,
    // silently dropping page 2's still-in-window filing.
    const { listingRequests } = mockPagedEfdFetch([
      [listingRow("aaaa0000-0000-0000-0000-000000000001", "11/20/2026"), malformedListingRow("bbbb0000-0000-0000-0000-000000000002")],
      [listingRow("cccc0000-0000-0000-0000-000000000003", "11/18/2026")],
    ]);
    const { fetchSenatePtrTradesSince } = await import("./senateefd.js");

    const trades = await fetchSenatePtrTradesSince("2025-01-01", 2);

    expect(trades).toHaveLength(2);
    expect(trades.map((t) => t.sourceUrl)).toEqual([
      "https://efdsearch.senate.gov/search/view/ptr/aaaa0000-0000-0000-0000-000000000001/",
      "https://efdsearch.senate.gov/search/view/ptr/cccc0000-0000-0000-0000-000000000003/",
    ]);
    expect(listingRequests).toEqual([
      { start: 0, length: 2 },
      { start: 2, length: 2 },
    ]);
  });
});
