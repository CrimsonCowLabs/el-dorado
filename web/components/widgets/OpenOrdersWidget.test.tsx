import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createPaperBroker, PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { replaceFormFor, type OpenOrder } from "../../lib/openOrders";
import type { TimeInForce } from "../../lib/orderTicket";
import OpenOrdersWidget, { ReplaceFields } from "./OpenOrdersWidget";

// The open-orders widget (eodgooch/OpenTerminal#200), server-rendered with renderToStaticMarkup like OrderTicketWidget.test.tsx.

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

  it("lists a Linked Portfolio's working orders, including ones placed outside El Dorado, with the Order Environment", () => {
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toContain("SELL 10 AAPL · Stop 120.00 · GTC");
    expect(html).toContain("Outside El Dorado");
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
    // It links to the Trading Switch's own row on the Settings board (#94).
    expect(html).toMatch(/<a [^>]*data-testid="trading-switch-link"[^>]*href="\/settings\/trading-switch"[^>]*>Settings › Trading Switch<\/a>/);
    expect(html).not.toContain("Settings › Brokers");
    expect(html.match(/<button[^>]*disabled=""[^>]*data-testid="(replace|cancel)-order"/g)).toHaveLength(4);
  });

  it("offers no REPLACE when the Broker can't replace orders (#130)", () => {
    answers.brokers = [{ id: "paper-broker", limits: { ...PAPER_BROKER_LIMITS, replace: false } }];
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html.match(/<button[^>]*disabled=""[^>]*data-testid="replace-order"/g)).toHaveLength(2);
    expect(html).toContain("This Broker can&#x27;t replace an order");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-testid="cancel-order"/);
  });

  it("shows an order that waits for approval as waiting, with how to approve it, and can cancel it (#130)", () => {
    const waiting = { ...working("A-1", { kind: "user" }), status: "awaiting_approval", approval: { where: "the Robinhood app", url: "https://applink.robinhood.com/a", expiresAt: null } };
    answers["open-orders"] = { environment: "production", orders: [waiting] };
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toContain("Not placed yet. <span class=\"amber\" data-testid=\"order-approval\">Approve it in the Robinhood app, or it won&#x27;t be placed.");
    expect(html).toContain('href="https://applink.robinhood.com/a"');
    expect(html).not.toContain("awaiting_approval");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="replace-order"/);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-testid="cancel-order"/);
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

// Order sessions (eodgooch/OpenTerminal#220, ADR-0013), on an order the paper broker is holding: placed at 21:00 ET, in
// `overnight`, to work in early, core and late, it rests until the early session.
describe("open orders working beyond core", () => {
  let order: OpenOrder;
  beforeEach(async () => {
    const broker = createPaperBroker({ now: () => new Date("2026-12-07T21:00:00-05:00") });
    await broker.placeOrder("PAPER-MARGIN", {
      clientOrderId: "c-ext",
      legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 5 }],
      type: "limit",
      timeInForce: "gtc",
      limitPrice: 150,
      sessions: ["early", "core", "late"],
    });
    order = { ...(await broker.orders("PAPER-MARGIN"))[0], placedBy: { kind: "user" } };
    answers = {
      portfolios: [{ id: 2, name: "Paper margin", link: link("sandbox") }],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
      settings: tradingSwitch("true"),
      "open-orders": { environment: "sandbox", orders: [order] },
    };
  });

  const replaceFields = (timeInForce: readonly TimeInForce[]) =>
    renderToStaticMarkup(<ReplaceFields order={order} form={replaceFormFor(order, timeInForce)} timeInForce={timeInForce} onChange={() => undefined} />);

  it("shows an order's sessions", () => {
    expect(renderToStaticMarkup(<OpenOrdersWidget />)).toContain("BUY 5 AAPL · Limit 150.00 · GTC · Early + core + late");
  });

  it("says a REPLACE keeps them, with their warning", () => {
    const html = replaceFields(["day", "gtc"]);
    expect(html).toMatch(/data-testid="replace-sessions"[^>]*>Sessions: Early \+ core \+ late \(kept\)/);
    expect(html).toContain("Outside core hours liquidity is thin");
  });

  it("lists only the time-in-force values the Broker declared", () => {
    expect(replaceFields(["day", "gtc"])).toContain(">GTC<");
    const dayOnly = replaceFields(["day"]);
    expect(dayOnly).toContain(">Day<");
    expect(dayOnly).not.toContain(">GTC<");
  });

  it("says so when the order's own time-in-force isn't one the Broker declared", () => {
    expect(replaceFields(["day"])).toMatch(/data-testid="replace-time-in-force-changed"[^>]*>This Broker doesn&#x27;t take GTC orders, so the replacement is Day\./);
    expect(replaceFields(["day", "gtc"])).not.toContain("replace-time-in-force-changed");
  });

  it("asks for the Broker's limits, to know its time-in-force values", () => {
    renderToStaticMarkup(<OpenOrdersWidget />);
    expect(queries.some((q) => q.queryKey[0] === "brokers")).toBe(true);
  });
});

// A working order whose sessions its Broker doesn't declare it takes (#36): tastytrade reads an
// `Ext` order placed in its own platform back with its likely sessions, but declares no
// `limits.sessions`, so it takes `core` orders only. A stubbed Broker stands in for it.
describe("an open order in sessions its Broker doesn't take", () => {
  const CORE_ONLY_LIMITS = { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit", "stop", "stop_limit"], timeInForce: ["day", "gtc"] };
  const ext = {
    ...working("771043", null),
    legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }],
    type: "limit",
    timeInForce: "day",
    limitPrice: 150.25,
    stopPrice: null,
    priceEffect: "debit",
    sessions: ["early", "core", "late"],
  };
  beforeEach(() => {
    queries = [];
    answers = {
      portfolios: [{ id: 2, name: "tastytrade", link: { ...link("sandbox"), brokerId: "tastytrade" } }],
      brokers: [{ id: "tastytrade", name: "tastytrade", enabled: true, limits: CORE_ONLY_LIMITS }],
      settings: tradingSwitch("true"),
      "open-orders": { environment: "sandbox", orders: [ext, working("771050", null)] },
    };
  });

  it("lists the order with its sessions", () => {
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toContain("BUY 10 AAPL · Limit 150.25 debit · Day · Early + core + late");
    expect(html.match(/data-testid="open-order"/g)).toHaveLength(2);
  });

  it("doesn't offer to replace it, says why, and still offers to cancel it", () => {
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    const replaceButtons = html.match(/<button[^>]*data-testid="replace-order"[^>]*>/g) ?? [];
    expect(replaceButtons).toHaveLength(2);
    expect(replaceButtons[0]).toContain("disabled");
    expect(replaceButtons[0]).toContain("This Broker doesn&#x27;t take orders in Early + core + late; change it at the Broker instead.");
    expect(replaceButtons[1]).not.toContain("disabled");
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*data-testid="cancel-order"/);
  });
});
