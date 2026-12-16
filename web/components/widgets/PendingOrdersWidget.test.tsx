import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import PendingOrdersWidget from "./PendingOrdersWidget";

// The Pending Orders widget (eodgooch/OpenTerminal#202), server-rendered with renderToStaticMarkup like OpenOrdersWidget.test.tsx.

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

const tradingSwitch = (value: string) => ({
  settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value }],
});

const pendingOrder = (over: Record<string, unknown> = {}) => ({
  id: 7,
  portfolioId: 2,
  portfolioName: "Paper margin",
  status: "pending",
  order: {
    legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10, optionType: null, strike: null, expiration: null, positionEffect: null }],
    type: "limit",
    timeInForce: "day",
    limitPrice: 150,
    stopPrice: null,
    priceEffect: null,
  },
  rationale: "AAPL looks cheap",
  environment: "sandbox",
  brokerId: "paper-broker",
  brokerAvailable: true,
  clientOrderId: null,
  brokerOrderId: null,
  createdAt: "2026-12-01 15:00:00",
  ...over,
});

describe("PendingOrdersWidget", () => {
  beforeEach(() => {
    queries = [];
    answers = {
      "pending-orders": [pendingOrder()],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day", "gtc"] } }],
      settings: tradingSwitch("true"),
    };
  });

  it("shows each Pending Order for review: its Linked Portfolio, Order Environment, the AI's reason and the order", () => {
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toContain("Paper margin");
    expect(html).toMatch(/data-testid="pending-order-environment"[^>]*>SANDBOX · paper trading/);
    expect(html).toContain("Proposed by the AI assistant (Pending Order #7): AAPL looks cheap");
    expect(html).toContain("BUY 10 AAPL · Limit 150.00 · Day");
  });

  it("is edited in the order ticket's fields, offering what the Broker declared", () => {
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toMatch(/placeholder="Symbol"[^>]*value="AAPL"/);
    expect(html).toMatch(/placeholder="Limit price"[^>]*value="150"/);
    expect(html).not.toContain(">Stop limit<");
  });

  it("can't be confirmed before an Order Preview, but can be rejected", () => {
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toMatch(/<button[^>]*data-testid="confirm-pending-order"[^>]*disabled/);
    expect(html).toMatch(/<button[^>]*data-testid="reject-pending-order"(?![^>]*disabled)[^>]*>/);
  });

  it("names a production order as real money", () => {
    answers["pending-orders"] = [pendingOrder({ environment: "production" })];
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toContain("PRODUCTION · real money");
    expect(html).toContain("CONFIRM (REAL MONEY)");
  });

  it("warns when the Trading Switch is off or the Broker is unavailable", () => {
    answers.settings = tradingSwitch("false");
    answers["pending-orders"] = [pendingOrder({ brokerAvailable: false })];
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toContain("Trading Switch is off");
    // It links to the Trading Switch's own row on the Settings board (#94).
    expect(html).toMatch(/<a [^>]*data-testid="trading-switch-link"[^>]*href="\/settings\/trading-switch"[^>]*>Settings › Trading Switch<\/a>/);
    expect(html).not.toContain("Settings › Brokers");
    expect(html).toContain("BROKER UNAVAILABLE");
  });

  it("offers to resend, unchanged, one whose send the Broker didn't confirm", () => {
    answers["pending-orders"] = [pendingOrder({ clientOrderId: "c-1" })];
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toContain("may have been placed");
    expect(html).not.toMatch(/placeholder="Symbol"/);
    expect(html).toMatch(/<button[^>]*data-testid="confirm-pending-order"(?![^>]*disabled)[^>]*>/);
  });

  it("keeps refetching, so a newly proposed order shows up", () => {
    renderToStaticMarkup(<PendingOrdersWidget />);
    expect(queries.find((q) => q.queryKey[0] === "pending-orders")?.refetchInterval).toEqual(expect.any(Number));
  });

  it("says when there is nothing to review", () => {
    answers["pending-orders"] = [];
    expect(renderToStaticMarkup(<PendingOrdersWidget />)).toContain("No Pending Orders");
  });
});

// Order sessions (eodgooch/OpenTerminal#220, ADR-0013), for a Pending Order at the paper broker.
describe("Pending Orders working beyond core", () => {
  const overnight = () => pendingOrder({ order: { ...pendingOrder().order, sessions: ["overnight", "early", "core", "late"] } });
  beforeEach(() => {
    answers = {
      "pending-orders": [overnight()],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
      settings: tradingSwitch("true"),
    };
  });

  it("shows the order's sessions", () => {
    expect(renderToStaticMarkup(<PendingOrdersWidget />)).toContain("BUY 10 AAPL · Limit 150.00 · Day · Overnight + early + core + late");
  });

  it("edits them in the ticket's session choice, starting from the proposed set, with the overnight warning", () => {
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toMatch(/data-testid="order-sessions"/);
    expect(html).toMatch(/<option value="overnight\+early\+core\+late" selected="">Overnight \+ early \+ core \+ late<\/option>/);
    expect(html).toContain(">Early + core + late<");
    expect(html).toContain("alternative trading system (ATS) with no price protection");
  });

  it("never quietly drops the proposed sessions, even before the Broker's limits arrive", () => {
    answers.brokers = undefined;
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toMatch(/data-testid="order-sessions-fixed"[^>]*>Sessions: Overnight \+ early \+ core \+ late/);
    expect(html).toContain("alternative trading system (ATS) with no price protection");
  });

  it("offers no session choice when its Broker takes core orders only", () => {
    answers["pending-orders"] = [pendingOrder()];
    answers.brokers = [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { ...PAPER_BROKER_LIMITS, sessions: undefined } }];
    expect(renderToStaticMarkup(<PendingOrdersWidget />)).not.toContain('data-testid="order-sessions"');
  });
});
