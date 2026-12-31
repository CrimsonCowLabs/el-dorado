import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PortfolioWidget, { SpreadEvaluationCell } from "./PortfolioWidget";

// Linked Portfolios (ADR-0011, eodgooch/OpenTerminal#196): a Linked Portfolio shows its Broker account and balances,
// and offers no way to add or delete a Transaction by hand. Server-rendered with
// renderToStaticMarkup, as OptionsWidget.test.tsx does (no DOM in this suite).

vi.mock("../../store/terminal", () => ({ useTerminal: () => () => undefined }));
vi.mock("../../lib/useQuotes", () => ({ useQuotes: () => ({ bySymbol: new Map() }) }));

/** What each query answers, by the first part of its key. */
let answers: Record<string, unknown> = {};
/** The options each query was made with, by the first part of its key. */
const asked: Record<string, { refetchInterval?: unknown }> = {};
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; refetchInterval?: unknown }) => {
    asked[String(options.queryKey[0])] = options;
    return { data: answers[String(options.queryKey[0])], error: null, isLoading: false };
  },
  useQueries: ({ queries }: { queries: unknown[] }) => queries.map(() => ({ data: undefined })),
  useMutation: () => ({ mutate: () => undefined, error: null, isPending: false }),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));

const link = { brokerId: "paper-broker", accountId: "PAPER-MARGIN", accountName: "Paper margin", environment: "sandbox", linkedAt: "x" };

describe("PortfolioWidget", () => {
  beforeEach(() => {
    answers = {
      positions: [
        { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, avgCost: 300, realizedPnl: 0, multiplier: 1 },
      ],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true }],
      balances: { cash: 25000, buyingPower: 50000, netLiquidation: 51260, currency: "USD", syncedAt: "x" },
    };
  });

  it("offers the entry forms for a manual Portfolio", () => {
    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    const html = renderToStaticMarkup(<PortfolioWidget />);
    expect(html).toContain("SINGLE LEG");
    expect(html).toContain(">ADD<");
    expect(html).not.toContain('data-testid="linked-portfolio"');
  });

  it("shows a Linked Portfolio's Broker account and balances, with no entry forms", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link }];
    const html = renderToStaticMarkup(<PortfolioWidget />).replace(/<!-- -->/g, "");
    expect(html).toContain('data-testid="linked-portfolio"');
    expect(html).toContain("Paper broker · Paper margin (sandbox)");
    expect(html).toContain("25,000.00");
    expect(html).toContain("50,000.00");
    expect(html).toContain("51,260.00");
    expect(html).not.toContain("SINGLE LEG");
    expect(html).not.toContain("CREDIT SPREAD");
    expect(html).not.toContain(">ADD<");
    // Its Broker-reported Position is still listed.
    expect(html).toContain("MSFT");
  });

  it("values a Broker position at its Broker's mark while there's no live quote (eodgooch/OpenTerminal#206)", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link }];
    answers.positions = [
      { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, avgCost: 300, realizedPnl: 0, multiplier: 1, markPrice: 312.5 },
    ];
    const html = renderToStaticMarkup(<PortfolioWidget />).replace(/<!-- -->/g, "");
    // Market value 10 × 312.50, unrealized (312.50 - 300) × 10.
    expect(html).toContain("3,125.00");
    expect(html).toContain("125.00");
  });

  it("offers to import a Linked Portfolio's older history, saying how far back it goes", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, fillsFrom: "2025-12-05T12:00:00.000Z" } }];
    const html = renderToStaticMarkup(<PortfolioWidget />).replace(/<!-- -->/g, "");
    expect(html).toContain("IMPORT OLDER HISTORY");
    expect(html).toContain(`History from ${new Date("2025-12-05T12:00:00.000Z").toLocaleDateString()}`);
  });

  it("shows a Linked Portfolio whose Broker's Plugin is off as frozen at its last sync (eodgooch/OpenTerminal#198)", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, brokerAvailable: false } }];
    answers.balances = { ...(answers.balances as object), syncedAt: "2026-01-02T15:00:00.000Z", reachable: false };
    const html = renderToStaticMarkup(<PortfolioWidget />).replace(/<!-- -->/g, "");
    expect(html).toContain('data-testid="broker-unavailable"');
    expect(html).toContain("BROKER UNAVAILABLE");
    expect(html).toContain(new Date("2026-01-02T15:00:00.000Z").toLocaleString());
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>IMPORT OLDER HISTORY/);
    // Still frozen at the last sync: its Positions and balances show.
    expect(html).toContain("MSFT");
    expect(html).toContain("25,000.00");
  });

  it("links the banner to its Broker's Plugin on the Plugins page, whether it's off or unreachable (eodgooch/OpenTerminal#254)", () => {
    const bannerLink = /data-testid="broker-unavailable"[\s\S]*<a [^>]*data-testid="broker-plugin-link"[^>]*href="\/settings\/plugins\/paper-broker"/;
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, brokerAvailable: false } }];
    expect(renderToStaticMarkup(<PortfolioWidget />)).toMatch(bannerLink);
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, brokerAvailable: true } }];
    answers.balances = { ...(answers.balances as object), reachable: false };
    expect(renderToStaticMarkup(<PortfolioWidget />)).toMatch(bannerLink);
  });

  it("says a switched-off Plugin is switched off in Settings, where its Plugin item is, not on the old Plugins page", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, brokerAvailable: false } }];
    const html = renderToStaticMarkup(<PortfolioWidget />);
    expect(html).toContain("its Plugin is switched off in Settings");
    expect(html).not.toContain("Plugins page");
  });

  it("shows the banner while the Broker can't be reached, and none while it can", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, brokerAvailable: true } }];
    answers.balances = { ...(answers.balances as object), reachable: false };
    expect(renderToStaticMarkup(<PortfolioWidget />)).toContain('data-testid="broker-unavailable"');
    answers.balances = { ...(answers.balances as object), reachable: true };
    expect(renderToStaticMarkup(<PortfolioWidget />)).not.toContain('data-testid="broker-unavailable"');
  });

  it("offers to unlink a Linked Portfolio, and not a manual one (eodgooch/OpenTerminal#198)", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link: { ...link, brokerAvailable: false } }];
    expect(renderToStaticMarkup(<PortfolioWidget />)).toContain(">UNLINK<");
    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    expect(renderToStaticMarkup(<PortfolioWidget />)).not.toContain(">UNLINK<");
  });

  it("refreshes a Linked Portfolio's Transactions and Positions on its own, so live fills appear without a reload", () => {
    answers.portfolios = [{ id: 2, name: "Paper broker Paper margin", link }];
    renderToStaticMarkup(<PortfolioWidget />);
    expect(asked.transactions.refetchInterval).toBeGreaterThan(0);
    expect(asked.positions.refetchInterval).toBeGreaterThan(0);

    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    renderToStaticMarkup(<PortfolioWidget />);
    expect(asked.transactions.refetchInterval).toBeFalsy();
  });
  it("shows an open Credit Spread as evaluating while its evaluation is pending without fetching", () => {
    // TanStack Query v5 while offline: no data, and neither isLoading nor isError.
    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    answers.positions = [
      { symbol: "SPY", instrumentType: "CREDIT_SPREAD", optionType: "PUT", expiration: "2026-12-18", quantity: 1, shortStrike: 580, longStrike: 575, shortQuantity: 1, longQuantity: 1, netCredit: 100, maxRisk: 400, realizedPnl: 0, multiplier: 100 },
    ];
    expect(renderToStaticMarkup(<PortfolioWidget />)).toContain("Evaluating…");
  });
});

// The recommendation cell of an open Credit Spread row (eodgooch/OpenTerminal#93).
const evaluated = {
  ok: true as const,
  recommendation: "LET_EXPIRE" as const,
  currentCostToClose: 0.1,
  unrealizedPnl: 0.9,
  pctMaxProfitCaptured: 0.9,
  shortLegDelta: 0.05,
  shortLegInTheMoney: false,
  daysToExpiration: 3,
};
const cell = (evaluation: Parameters<typeof SpreadEvaluationCell>[0]["evaluation"]) =>
  renderToStaticMarkup(<SpreadEvaluationCell evaluation={evaluation} />);

describe("SpreadEvaluationCell", () => {
  it("waits while there is no data and no error, or no query yet", () => {
    expect(cell({ data: undefined, isError: false, error: null })).toContain("Evaluating…");
    expect(cell(undefined)).toContain("Evaluating…");
  });

  it("shows the server's error", () => {
    const html = cell({ data: undefined, isError: true, error: new Error("chain unavailable") });
    expect(html).toContain("Couldn&#x27;t evaluate");
    expect(html).toContain('title="chain unavailable"');
  });

  it("shows the recommendation with profit captured and days left", () => {
    const html = cell({ data: evaluated, isError: false, error: null }).replace(/<!-- -->/g, "");
    expect(html).toContain("LET EXPIRE");
    expect(html).toContain("90% captured, 3d");
  });
});
