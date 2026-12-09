import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createPaperBroker, PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { buildReplacement, replaceFormFor, type OpenOrder, type ReplacementOrder } from "../../lib/openOrders";
import { noPreview, type PreviewedOrder, type TimeInForce } from "../../lib/orderTicket";
import OpenOrdersWidget, { notReplacing, ReplaceFields } from "./OpenOrdersWidget";

// The open-orders widget (#200), server-rendered with renderToStaticMarkup like OrderTicketWidget.test.tsx.

let answers: Record<string, unknown> = {};
/**
 * Widget state to start from, keyed by the initial value the widget gives useState (noPreview, notReplacing),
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

// Order sessions (#220, ADR-0013), on an order the paper broker is holding: placed at 21:00 ET, in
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

// An Order Preview's warnings stop the replacement until a person ticks that they read them (#26).
describe("the replace view with an Order Preview on show", () => {
  const WARNING = "this order needs $150000.00 of buying power, more than the account's $50000.00";
  const order = working("PAPER-1", { kind: "user" }) as OpenOrder;
  const form = replaceFormFor(order, PAPER_BROKER_LIMITS.timeInForce);
  const replacement = (buildReplacement(order, form) as { order: ReplacementOrder }).order;
  const previewed = (warnings: string[], acknowledged?: boolean): PreviewedOrder<ReplacementOrder> => ({
    order: replacement,
    portfolioId: 2,
    response: { clientOrderId: "c-2", environment: "sandbox", preview: { buyingPowerEffect: null, fees: 0, warnings }, expiresAt: "2999-01-01T00:00:00.000Z" },
    acknowledged,
  });
  const SEND_DISABLED = /<button[^>]*data-testid="send-replacement"[^>]*disabled/;
  const TICKED = /<input[^>]*data-testid="acknowledge-warnings"[^>]*checked/;

  beforeEach(() => {
    answers = {
      portfolios: [{ id: 2, name: "Paper margin", link: link("sandbox") }],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
      settings: tradingSwitch("true"),
      "open-orders": { environment: "sandbox", orders: [order] },
    };
    seeded.set(notReplacing, { order, form });
  });
  afterEach(() => seeded.clear());

  it("shows the warnings with an unticked box, and SEND REPLACEMENT stays off until it is ticked", () => {
    seeded.set(noPreview, previewed([WARNING]));
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toContain("this order needs $150000.00 of buying power");
    expect(html).toContain("I&#x27;ve read these warnings");
    expect(html).not.toMatch(TICKED);
    expect(html).toMatch(SEND_DISABLED);
  });

  it("turns SEND REPLACEMENT on once the box is ticked", () => {
    seeded.set(noPreview, previewed([WARNING], true));
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).toMatch(TICKED);
    expect(html).not.toMatch(SEND_DISABLED);
  });

  it("shows no box for a preview without warnings, and SEND REPLACEMENT works as before", () => {
    seeded.set(noPreview, previewed([]));
    const html = renderToStaticMarkup(<OpenOrdersWidget />);
    expect(html).not.toContain("acknowledge-warnings");
    expect(html).not.toMatch(SEND_DISABLED);
  });
});
