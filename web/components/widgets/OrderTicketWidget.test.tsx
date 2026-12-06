import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OrderTicketWidget from "./OrderTicketWidget";

// The order ticket (#199), server-rendered with renderToStaticMarkup like PortfolioWidget.test.tsx.

let answers: Record<string, unknown> = {};
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({ data: answers[String(options.queryKey[0])], error: null, isLoading: false }),
  useMutation: () => ({ mutate: () => undefined, reset: () => undefined, error: null, isPending: false }),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));

const link = (environment: string) => ({
  brokerId: "paper-broker",
  accountId: "PAPER-MARGIN",
  accountName: "Paper margin",
  environment,
  linkedAt: "x",
  fillsFrom: null,
  fillsThrough: null,
  brokerAvailable: true,
});
const tradingSwitch = (value: string) => ({
  settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value }],
});

describe("OrderTicketWidget", () => {
  beforeEach(() => {
    answers = {
      portfolios: [
        { id: 1, name: "Main", link: null },
        { id: 2, name: "Paper margin", link: link("sandbox") },
      ],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"] } }],
      settings: tradingSwitch("true"),
    };
  });

  it("offers only Linked Portfolios and always shows the Order Environment", () => {
    const html = renderToStaticMarkup(<OrderTicketWidget />);
    expect(html).toContain("Paper margin");
    expect(html).not.toContain(">Main<");
    expect(html).toMatch(/data-testid="order-environment"[^>]*>SANDBOX/);
  });

  it("shows a production portfolio as real money", () => {
    answers.portfolios = [{ id: 3, name: "Live", link: link("production") }];
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toContain("PRODUCTION · real money");
  });

  it("offers only the order types and time-in-force the Broker declared", () => {
    const html = renderToStaticMarkup(<OrderTicketWidget />);
    expect(html).toContain(">Limit<");
    expect(html).not.toContain(">Stop limit<");
    expect(html).not.toContain(">GTC<");
  });

  it("can't place before a preview", () => {
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toMatch(/<button[^>]*data-testid="place-order"[^>]*disabled/);
  });

  it("says plainly when the Trading Switch is off", () => {
    answers.settings = tradingSwitch("false");
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toContain("The Trading Switch is off");
  });

  it("points to linking an account when there's no Linked Portfolio", () => {
    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toContain("LINK ACCOUNT");
  });
});
