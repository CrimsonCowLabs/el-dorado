import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OpenOrdersWidget from "./OpenOrdersWidget";

// The open-orders widget (#200), server-rendered with renderToStaticMarkup like OrderTicketWidget.test.tsx.

let answers: Record<string, unknown> = {};
let queries: Array<{ queryKey: unknown[]; refetchInterval?: unknown }> = [];
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[]; refetchInterval?: unknown }) => {
    queries.push(options);
    return { data: answers[String(options.queryKey[0])], error: null, isLoading: false };
  },
  useMutation: () => ({ mutate: () => undefined, reset: () => undefined, error: null, isPending: false }),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
}));

const link = (environment: string, brokerAvailable = true) => ({
  brokerId: "paper-broker",
  accountId: "PAPER-MARGIN",
  accountName: "Paper margin",
  environment,
  linkedAt: "x",
  fillsFrom: null,
  fillsThrough: null,
  brokerAvailable,
});
const tradingSwitch = (value: string) => ({
  settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value }],
});
const working = (id: string, placedBy: unknown) => ({
  id,
  clientOrderId: `c-${id}`,
  status: "open",
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 10 }],
  type: "stop",
  timeInForce: "gtc",
  limitPrice: null,
  stopPrice: 120,
  priceEffect: null,
  submittedAt: "2026-12-01T15:00:00.000Z",
  placedBy,
});

describe("OpenOrdersWidget", () => {
  beforeEach(() => {
    queries = [];
    answers = {
      portfolios: [
        { id: 1, name: "Main", link: null },
        { id: 2, name: "Paper margin", link: link("sandbox") },
      ],
      settings: tradingSwitch("true"),
      "open-orders": { environment: "sandbox", orders: [working("PAPER-1", { kind: "user" }), working("PAPER-2", null)] },
    };
  });

  it("lists a Linked Portfolio's working orders, including ones placed outside OpenTerminal, with the Order Environment", () => {
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toContain("SELL 10 AAPL · Stop 120.00 · GTC");
    expect(html).toContain("Outside OpenTerminal");
    expect(html).toMatch(/data-testid="order-environment"[^>]*>SANDBOX/);
    expect(html).not.toContain(">Main<");
  });

  it("refetches the working orders every few seconds", () => {
    renderToStaticMarkup(<OpenOrdersWidget />);
    const openOrders = queries.find((q) => q.queryKey[0] === "open-orders");
    expect(openOrders?.queryKey).toEqual(["open-orders", 2]);
    expect(openOrders?.refetchInterval).toBe(5_000);
  });

  it("offers replace and cancel on each order", () => {
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html.match(/data-testid="replace-order"/g)).toHaveLength(2);
    expect(html.match(/data-testid="cancel-order"/g)).toHaveLength(2);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-testid="cancel-order"/);
  });

  it("blocks replace and cancel while the Trading Switch is off, and says so", () => {
    answers.settings = tradingSwitch("false");
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toContain("The Trading Switch is off");
    expect(html.match(/<button[^>]*disabled=""[^>]*data-testid="(replace|cancel)-order"/g)).toHaveLength(4);
  });

  it("says when there are no working orders", () => {
    answers["open-orders"] = { environment: "sandbox", orders: [] };
    expect(renderToStaticMarkup(<OpenOrdersWidget />)).toContain("No working orders");
  });

  it("points to linking an account when there's no Linked Portfolio", () => {
    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    expect(renderToStaticMarkup(<OpenOrdersWidget />)).toContain("LINK ACCOUNT");
  });
});
