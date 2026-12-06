import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import PortfolioWidget from "./PortfolioWidget";

// Linked Portfolios (ADR-0011, #196): a Linked Portfolio shows its Broker account and balances,
// and offers no way to add or delete a Transaction by hand. Server-rendered with
// renderToStaticMarkup, as OptionsWidget.test.tsx does (no DOM in this suite).

vi.mock("../../store/terminal", () => ({ useTerminal: () => () => undefined }));
vi.mock("../../lib/useQuotes", () => ({ useQuotes: () => ({ bySymbol: new Map() }) }));

/** What each query answers, by the first part of its key. */
let answers: Record<string, unknown> = {};
vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => ({ data: answers[String(queryKey[0])], error: null, isLoading: false }),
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
});
