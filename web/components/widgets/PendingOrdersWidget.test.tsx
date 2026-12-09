import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { noPreview, type PreviewedOrder } from "../../lib/orderTicket";
import PendingOrdersWidget from "./PendingOrdersWidget";

// The Pending Orders widget (#202), server-rendered with renderToStaticMarkup like OpenOrdersWidget.test.tsx.

let answers: Record<string, unknown> = {};
/**
 * Widget state to start from, keyed by the initial value the widget gives useState (noPreview),
 * so a test can render it with an Order Preview on show: renderToStaticMarkup can't type or click.
 */
const seeded = new Map<unknown, unknown>();
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useState: (initial: unknown) => (seeded.has(initial) ? [seeded.get(initial), () => undefined] : actual.useState(initial)) };
});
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

// Order sessions (#220, ADR-0013), for a Pending Order at the paper broker.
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

// An Order Preview's warnings stop the order until a person ticks that they read them (#26).
describe("a Pending Order with an Order Preview on show", () => {
  const WARNING = "this order needs $150000.00 of buying power, more than the account's $50000.00";
  const previewed = (warnings: string[], acknowledged?: boolean): PreviewedOrder<unknown> => ({
    order: pendingOrder().order,
    portfolioId: 2,
    response: { clientOrderId: "c-1", environment: "sandbox", preview: { buyingPowerEffect: -1_500, fees: 0, warnings }, expiresAt: "2999-01-01T00:00:00.000Z" },
    acknowledged,
  });
  const CONFIRM_DISABLED = /<button[^>]*data-testid="confirm-pending-order"[^>]*disabled/;
  const TICKED = /<input[^>]*data-testid="acknowledge-warnings"[^>]*checked/;

  beforeEach(() => {
    answers = {
      "pending-orders": [pendingOrder()],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
      settings: tradingSwitch("true"),
    };
  });
  afterEach(() => seeded.clear());

  it("shows the warnings with an unticked box, and CONFIRM stays off until it is ticked", () => {
    seeded.set(noPreview, previewed([WARNING]));
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toContain("this order needs $150000.00 of buying power");
    expect(html).toContain("I&#x27;ve read these warnings");
    expect(html).not.toMatch(TICKED);
    expect(html).toMatch(CONFIRM_DISABLED);
  });

  it("turns CONFIRM on once the box is ticked", () => {
    seeded.set(noPreview, previewed([WARNING], true));
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).toMatch(TICKED);
    expect(html).not.toMatch(CONFIRM_DISABLED);
  });

  it("shows no box for a preview without warnings, and CONFIRM works as before", () => {
    seeded.set(noPreview, previewed([]));
    const html = renderToStaticMarkup(<PendingOrdersWidget />);
    expect(html).not.toContain("acknowledge-warnings");
    expect(html).not.toMatch(CONFIRM_DISABLED);
  });
});
