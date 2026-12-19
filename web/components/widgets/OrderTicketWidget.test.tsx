import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  EMPTY_LEG,
  EMPTY_MULTI_LEG_TICKET,
  EMPTY_TICKET,
  offeredChoices,
  type OrderTicketForm,
} from "../../lib/orderTicket";
import OrderTicketWidget, { MultiLegFields, SingleLegFields } from "./OrderTicketWidget";
import { PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// The order ticket (eodgooch/OpenTerminal#199), server-rendered with renderToStaticMarkup like PortfolioWidget.test.tsx.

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
    const html = renderToStaticMarkup(<OrderTicketWidget />);
    expect(html).toContain("The Trading Switch is off");
    // It links to the Trading Switch's own row on the Settings board (#94).
    expect(html).toMatch(/<a [^>]*data-testid="trading-switch-link"[^>]*href="\/settings\/trading-switch"[^>]*>Settings › Trading Switch<\/a>/);
    expect(html).not.toContain("Settings › Brokers");
  });

  it("links to its Broker's Plugin on the Plugins page when that Plugin is off, and not while it's on (eodgooch/OpenTerminal#254)", () => {
    expect(renderToStaticMarkup(<OrderTicketWidget />)).not.toContain('data-testid="broker-plugin-link"');
    answers.portfolios = [{ id: 2, name: "Paper margin", link: { ...link("sandbox"), brokerAvailable: false } }];
    const html = renderToStaticMarkup(<OrderTicketWidget />);
    expect(html).toContain("BROKER UNAVAILABLE");
    expect(html).toMatch(/<a [^>]*data-testid="broker-plugin-link"[^>]*href="\/settings\/plugins\/paper-broker"/);
  });

  it("doesn't offer a Linked Portfolio whose Broker takes no orders, and says why (#125)", () => {
    answers.portfolios = [{ id: 4, name: "Robinhood Individual", link: { ...link("production"), brokerId: "robinhood" } }];
    answers.brokers = [{ id: "robinhood", name: "Robinhood", enabled: true, limits: { maxLegs: 1, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: [], timeInForce: ["day", "gtc"] } }];
    const html = renderToStaticMarkup(<OrderTicketWidget />);
    expect(html).toContain("view only");
    expect(html).not.toContain("Robinhood Individual");
    expect(html).not.toContain("PLACE");
  });

  it("points to linking an account when there's no Linked Portfolio", () => {
    answers.portfolios = [{ id: 1, name: "Main", link: null }];
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toContain("LINK ACCOUNT");
  });

  // Multi-leg orders (eodgooch/OpenTerminal#201).
  it("offers a multi-leg order only when the Broker declares it takes more than one option Leg", () => {
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toContain("MULTI-LEG");
    answers.brokers = [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 1, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["limit"], timeInForce: ["day"] } }];
    expect(renderToStaticMarkup(<OrderTicketWidget />)).not.toContain("MULTI-LEG");
  });
});

describe("MultiLegFields", () => {
  const legs = (n: number) => Array.from({ length: n }, (_, i) => ({ ...EMPTY_LEG, strike: String(400 + i) }));
  const render = (n: number, maxLegs: number) =>
    renderToStaticMarkup(<MultiLegFields form={{ ...EMPTY_MULTI_LEG_TICKET, legs: legs(n) }} maxLegs={maxLegs} timeInForce={["day", "gtc"]} onChange={() => undefined} />);

  it("shows each Leg with its side, option and contracts, and a net debit or credit price", () => {
    const html = render(2, 4);
    expect(html.match(/data-testid="order-leg"/g)).toHaveLength(2);
    expect(html).toContain('placeholder="Contracts"');
    expect(html).toContain('placeholder="Strike"');
    expect(html).toContain(">Debit<");
    expect(html).toContain(">Credit<");
    expect(html).toContain('placeholder="Net price"');
  });

  it("adds Legs only up to the Broker's maximum, and removes them only down to two", () => {
    expect(render(2, 4)).not.toContain('data-testid="remove-leg"');
    expect(render(2, 4)).not.toMatch(/<button[^>]*data-testid="add-leg"[^>]*disabled/);
    const full = render(3, 3);
    expect(full.match(/data-testid="remove-leg"/g)).toHaveLength(3);
    expect(full).toMatch(/<button[^>]*data-testid="add-leg"[^>]*disabled/);
    expect(full).toContain("3 of at most 3 Legs");
  });
});

// Order sessions (eodgooch/OpenTerminal#220, ADR-0013), with the paper broker's own declared limits.
describe("order ticket sessions", () => {
  const coreOnly = { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"] } as const;
  const singleLeg = (patch: Partial<OrderTicketForm>, limits: Parameters<typeof offeredChoices>[0] = PAPER_BROKER_LIMITS) =>
    renderToStaticMarkup(<SingleLegFields form={{ ...EMPTY_TICKET, symbol: "AAPL", ...patch }} choices={offeredChoices(limits)} onChange={() => undefined} />);

  // Monday 2026-12-07, 18:00 ET: the late session.
  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-07T18:00:00-05:00") }));
  afterEach(() => vi.useRealTimers());

  it("offers no session choice for a core-only Broker", () => {
    expect(singleLeg({}, coreOnly)).not.toContain('data-testid="order-sessions"');
  });

  it("offers the Broker's declared sets for an equity limit order, and only then", () => {
    const html = singleLeg({});
    expect(html).toMatch(/data-testid="order-sessions"/);
    expect(html).toContain(">Core only<");
    expect(html).toContain(">Early + core + late<");
    expect(html).toContain(">Overnight + early + core + late<");
    expect(singleLeg({ type: "market" })).not.toContain('data-testid="order-sessions"');
    expect(singleLeg({ instrumentType: "OPTION" })).not.toContain('data-testid="order-sessions"');
  });

  it("shows the current Market Session on an equity order", () => {
    expect(singleLeg({})).toMatch(/data-testid="market-session"[^>]*>● NYSE ARCA LATE/);
    expect(singleLeg({}, coreOnly)).toMatch(/data-testid="market-session"[^>]*>● NYSE ARCA LATE/);
  });

  it("warns once the sessions go beyond core, and not before", () => {
    expect(singleLeg({})).not.toContain('data-testid="sessions-warning"');
    const ext = singleLeg({ sessions: ["early", "core", "late"] });
    expect(ext).toMatch(/data-testid="sessions-warning"[^>]*>⚠ Outside core hours liquidity is thin, spreads are wider, and prices can move sharply on news\.</);
    expect(ext).not.toContain("ATS");
  });

  it("adds the overnight warning when overnight is included", () => {
    const html = singleLeg({ sessions: ["overnight", "early", "core", "late"] });
    expect(html).toContain("Overnight, an order may be routed to an alternative trading system (ATS) with no price protection, and a fill before midnight ET is dated the next trading day.");
  });

  it("offers the choice in the ticket itself when the Linked Portfolio's Broker declares extended sets", () => {
    answers = {
      portfolios: [{ id: 2, name: "Paper margin", link: link("sandbox") }],
      brokers: [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
      settings: tradingSwitch("true"),
    };
    expect(renderToStaticMarkup(<OrderTicketWidget />)).toMatch(/data-testid="order-sessions"/);
  });
});

// Per-class options sessions (eodgooch/OpenTerminal#211): an option Leg shows its underlying's options phase and close.
describe("order ticket options session", () => {
  const choices = offeredChoices(undefined);
  const singleLeg = (patch: Partial<OrderTicketForm>) =>
    renderToStaticMarkup(<SingleLegFields form={{ ...EMPTY_TICKET, ...patch }} choices={choices} onChange={() => undefined} />);
  const multiLeg = (symbol: string) =>
    renderToStaticMarkup(<MultiLegFields form={{ ...EMPTY_MULTI_LEG_TICKET, symbol }} maxLegs={4} timeInForce={["day"]} onChange={() => undefined} />);

  beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-07T16:05:00-05:00") }));
  afterEach(() => vi.useRealTimers());

  it("shows SPY's options still open after 16:00, until 16:15, on an option Leg", () => {
    expect(singleLeg({ instrumentType: "OPTION", symbol: "SPY" })).toMatch(/data-testid="options-session"[^>]*>● SPY OPTIONS OPEN · RTH UNTIL 16:15/);
    expect(multiLeg("spy")).toMatch(/data-testid="options-session"[^>]*>● SPY OPTIONS OPEN · RTH UNTIL 16:15/);
  });

  it("shows a class on no list closed after 16:00", () => {
    expect(singleLeg({ instrumentType: "OPTION", symbol: "OTDEMO" })).toMatch(/data-testid="options-session"[^>]*>● OTDEMO OPTIONS CLOSED/);
  });

  it("shows nothing for an equity order or before a symbol is typed", () => {
    expect(singleLeg({ instrumentType: "EQUITY", symbol: "SPY" })).not.toContain("options-session");
    expect(singleLeg({ instrumentType: "OPTION", symbol: "" })).not.toContain("options-session");
    expect(multiLeg("")).not.toContain("options-session");
  });
});
