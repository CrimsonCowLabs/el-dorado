// The AI assistant's propose_order Tool Call (ADR-0011, eodgooch/OpenTerminal#202). Per ADR-0002 and ADR-0011 the
// model never sends an order itself: it can only create a Pending Order, which the user edits,
// previews and confirms (or rejects) in the Pending Orders widget before anything reaches a
// Broker. This module deliberately reaches only proposePendingOrder: nothing here can preview,
// place, replace or cancel an order. Like a Plugin, it can't acknowledge an Order Preview's
// warnings (#26): the person confirming the Pending Order does that.
//
// Unlike propose_transaction, which works on the first Portfolio, it takes the Linked Portfolio
// explicitly, by name or id, and refuses a manual Portfolio. Or it takes the Broker the User named
// (#226), whichever Portfolio they are looking at, and finds the Linked Portfolio there itself:
//   - only among the asking User's own Linked Portfolios at that Broker, never another User's;
//   - for an order that needs something held (shares to sell, shares covering a short call, an
//     option to close), only those that hold it at their last sync; for one that needs nothing
//     held (a buy), any of them;
//   - exactly one: the Pending Order goes there, and the result says which; more than one: the
//     assistant is told to ask the User which; none at that Broker: it gets App Help's LINK
//     ACCOUNT steps and link (#221) to give the User, never steps for trading by hand at the Broker.
import { BROKER_INSTRUMENT_TYPES, BROKER_ORDER_TYPES, BROKER_SESSIONS, BROKER_TIME_IN_FORCE } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { AppHelp } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { linkedPortfoliosAt, linkedPositions, listLinkedPortfolios } from "../linkedPortfolios.js";
import { proposePendingOrder } from "../pendingOrders.js";
import { usersPortfolios } from "../portfolioOwnership.js";
import { brokerRegistry, type BrokerSummary } from "../plugins/brokers.js";
import type { SingleLegPosition } from "../positionsFold.js";
import { runGetAppHelpTool } from "./helpTools.js";
import type { ToolDef } from "./types.js";
import type { AiToolContext } from "./toolRegistry.js";

export const PROPOSE_ORDER_TOOL: ToolDef = {
  name: "propose_order",
  description:
    "Propose an order to the Broker of one of the user's Linked Portfolios. This does NOT send the order: it creates a " +
    "Pending Order that the user must review, preview and confirm (or reject) in the Pending Orders widget before " +
    "anything reaches the Broker. If the Broker's Order Preview has warnings, only the user, having read them, can send it. " +
    "Name the Linked Portfolio by its name or id; a manual Portfolio can't take orders. When the User names a Broker " +
    '("on tastytrade") rather than a Linked Portfolio, pass broker instead, whichever Portfolio they are looking at: ' +
    "the order goes to their one Linked Portfolio there that holds what it needs (the shares, for a covered call), and " +
    "you tell them which one it went to. If several fit, ask the User which and propose again naming it. If they have " +
    "no Linked Portfolio at that Broker, give them the LINK ACCOUNT steps and link the result carries, exactly as they " +
    "come; never give steps for placing the trade by hand at the Broker. " +
    "An order is 1 Leg, or 2 to 4 option Legs at one net limit price that is a debit or a credit.",
  parameters: {
    type: "object",
    properties: {
      portfolio: { type: "string", description: "The Linked Portfolio's name or id. Leave it out when you pass broker." },
      broker: { type: "string", description: 'The Broker the User named, by its id or name ("tastytrade"), when they named no Linked Portfolio.' },
      legs: {
        type: "array",
        description: "The order's Legs.",
        items: {
          type: "object",
          properties: {
            instrumentType: { type: "string", enum: [...BROKER_INSTRUMENT_TYPES] },
            symbol: { type: "string", description: "Ticker symbol (the underlying, for an option)." },
            side: { type: "string", enum: ["BUY", "SELL"] },
            quantity: { type: "number", description: "Shares, or whole option contracts." },
            optionType: { type: "string", enum: ["CALL", "PUT"], description: "Required for an OPTION Leg." },
            strike: { type: "number", description: "Required for an OPTION Leg." },
            expiration: { type: "string", description: "YYYY-MM-DD. Required for an OPTION Leg." },
            positionEffect: { type: "string", enum: ["open", "close"], description: "Optional: whether it opens or closes a position." },
          },
          required: ["instrumentType", "symbol", "side", "quantity"],
        },
      },
      type: { type: "string", enum: [...BROKER_ORDER_TYPES] },
      timeInForce: { type: "string", enum: [...BROKER_TIME_IN_FORCE] },
      limitPrice: { type: "number", description: "Required for limit and stop_limit orders (the net price, for a multi-leg order)." },
      stopPrice: { type: "number", description: "Required for stop and stop_limit orders." },
      priceEffect: { type: "string", enum: ["debit", "credit"], description: "Required for a multi-leg order: whether its net price is a debit or a credit." },
      sessions: {
        type: "array",
        items: { type: "string", enum: [...BROKER_SESSIONS] },
        description:
          "Optional: the Market Sessions the order works in, one of the sets the Broker declares (e.g. early, core, late for " +
          "extended hours). Left out, core (regular hours) only. Beyond core, only a single-leg EQUITY limit order.",
      },
      rationale: { type: "string", description: "Briefly, why you propose this order; shown to the user beside it." },
    },
    required: ["legs", "type", "timeInForce"],
  },
};

export type ProposeOrderResult =
  | { ok: true; pendingOrderId: number; portfolio: string; environment: string | null; status: "pending"; note: string }
  | {
      ok: false;
      error: string;
      /** The User's Linked Portfolios the order could go to, when they have to say which. */
      choices?: string[];
      /** App Help's LINK ACCOUNT steps and link, when there is no Linked Portfolio to propose to (#226). */
      linkAccount?: AppHelp;
    };

type Leg = { instrumentType?: unknown; symbol?: unknown; side?: unknown; quantity?: unknown; optionType?: unknown; strike?: unknown; expiration?: unknown; positionEffect?: unknown };

const sameSymbol = (a: unknown, b: string) => typeof a === "string" && a.trim().toUpperCase() === b.toUpperCase();

/** The Position holding `leg`'s option contract, if any. */
const optionHeld = (positions: readonly SingleLegPosition[], leg: Leg) =>
  positions.find(
    (p) => p.instrumentType === "OPTION" && sameSymbol(leg.symbol, p.symbol) && p.optionType === leg.optionType && p.strike === Number(leg.strike) && p.expiration === leg.expiration
  );

/**
 * What `legs` need held that `positions` lack, in words; none when they hold it all (#226). An
 * order needs held: shares it sells (unless a short sale, positionEffect "open"); a short to cover
 * when it buys to close; the option contracts a closing option Leg closes (a Leg without
 * positionEffect closes when the Portfolio holds that contract the other way); and 100 shares of
 * the underlying for each call it sells to open beyond the calls it buys (a covered call), on top
 * of the shares covering calls the Portfolio has already sold. A buy that opens needs nothing held.
 */
export function missingHoldings(positions: readonly SingleLegPosition[], legs: unknown): string[] {
  if (!Array.isArray(legs)) return [];
  const missing: string[] = [];
  const shares = new Map<string, number>();
  const shortCalls = new Map<string, number>();
  const add = (map: Map<string, number>, symbol: string, n: number) => map.set(symbol, (map.get(symbol) ?? 0) + n);
  for (const leg of legs as Leg[]) {
    if (typeof leg !== "object" || leg === null || typeof leg.symbol !== "string" || leg.symbol.trim() === "") continue;
    const symbol = leg.symbol.trim().toUpperCase();
    const quantity = Number(leg.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) continue;
    const sells = leg.side === "SELL";
    if (leg.instrumentType === "EQUITY") {
      if (sells && leg.positionEffect !== "open") add(shares, symbol, quantity);
      else if (!sells && leg.positionEffect === "close") add(shares, symbol, -quantity);
      continue;
    }
    if (leg.instrumentType !== "OPTION") continue;
    const held = optionHeld(positions, leg)?.quantity ?? 0;
    const closes = leg.positionEffect === "close" || (leg.positionEffect === undefined && (sells ? held > 0 : held < 0));
    if (closes) {
      if (sells ? held < quantity : -held < quantity) {
        missing.push(`${quantity} ${sells ? "long" : "short"} ${symbol} ${leg.expiration} ${leg.strike} ${leg.optionType} to close`);
      }
    } else if (leg.optionType === "CALL") add(shortCalls, symbol, sells ? quantity : -quantity);
  }
  for (const [symbol, calls] of shortCalls) if (calls > 0) add(shares, symbol, calls * 100);
  for (const [symbol, need] of shares) {
    if (need === 0) continue;
    // Shares already covering calls the Portfolio has sold don't cover more.
    const covering = positions
      .filter((p) => p.instrumentType === "OPTION" && p.optionType === "CALL" && p.quantity < 0 && p.symbol.toUpperCase() === symbol)
      .reduce((sum, p) => sum - p.quantity * p.multiplier, 0);
    const owned = positions.find((p) => p.instrumentType === "EQUITY" && p.symbol.toUpperCase() === symbol)?.quantity ?? 0;
    const held = need > 0 ? owned - covering : owned;
    if (need > 0 && held < need) missing.push(`${need} shares of ${symbol}`);
    if (need < 0 && held > need) missing.push(`a short of ${-need} shares of ${symbol} to cover`);
  }
  return missing;
}

/** The registered Broker `name` names, by its id or name (case ignored). */
function brokerNamed(name: string): BrokerSummary | undefined {
  const wanted = name.trim().toLowerCase();
  return brokerRegistry.list().find((b) => b.id.toLowerCase() === wanted || b.name.toLowerCase() === wanted);
}

/** One of the User's own Portfolios by id or name (case ignored), with whether it is linked and to which Broker. */
function ownPortfolio(userId: number, ref: unknown): { id: number; brokerId: string | null } | undefined {
  const linked = new Map(listLinkedPortfolios(brokerRegistry, [userId]).map((p) => [p.id, p.link.brokerId]));
  const text = typeof ref === "number" ? String(ref) : typeof ref === "string" ? ref.trim() : "";
  const all = usersPortfolios(userId);
  // An exact name first, as proposePendingOrder takes it.
  const found =
    all.find((p) => String(p.id) === text || p.name === text) ?? all.find((p) => p.name.toLowerCase() === text.toLowerCase());
  return found && { id: found.id, brokerId: linked.get(found.id) ?? null };
}

/** App Help's LINK ACCOUNT steps for the User, for `broker` when given, or undefined if there are none. */
async function linkAccountHelp(context: AiToolContext, broker?: string): Promise<AppHelp | undefined> {
  const help = await runGetAppHelpTool({ topic: "link-account", ...(broker ? { broker } : {}) }, context);
  return help.ok ? help.help : undefined;
}

/**
 * The User's own Linked Portfolio at `broker` that the order goes to (#226), or why there is none
 * or the User has to say which.
 */
async function pickAtBroker(
  broker: BrokerSummary,
  legs: unknown,
  context: AiToolContext
): Promise<{ ok: true; id: number; name: string; why: string } | Extract<ProposeOrderResult, { ok: false }>> {
  const atBroker = linkedPortfoliosAt(brokerRegistry, context.userId, broker.id);
  if (atBroker.length === 0) {
    const linkAccount = await linkAccountHelp(context, broker.id);
    return {
      ok: false,
      error:
        `the User has no Linked Portfolio at ${broker.name}, and an order is proposed only to one. Give them the LINK ACCOUNT ` +
        `steps and link in linkAccount as they come, so they can link their ${broker.name} account and then ask again; ` +
        `don't give steps for placing the trade by hand at ${broker.name}.`,
      ...(linkAccount ? { linkAccount } : {}),
    };
  }
  const label = (p: { id: number; name: string }) => `"${p.name}" (id ${p.id})`;
  const holdings = atBroker.map((p) => ({ p, missing: missingHoldings(linkedPositions(p.id) ?? [], legs) }));
  const fit = holdings.filter((l) => l.missing.length === 0).map((l) => l.p);
  // Whether the order needs anything held at all: a buy that opens doesn't.
  const needsHeld = missingHoldings([], legs).length > 0;
  if (fit.length === 0) {
    return {
      ok: false,
      error:
        `none of the User's Linked Portfolios at ${broker.name} holds what this order needs, at its last sync: ` +
        holdings.map((l) => `${label(l.p)} lacks ${l.missing.join(" and ")}`).join("; ") +
        ". Tell the User; don't propose it elsewhere.",
    };
  }
  if (fit.length > 1) {
    const choices = fit.map(label);
    return {
      ok: false,
      error:
        `more than one of the User's Linked Portfolios at ${broker.name} ${needsHeld ? "holds what this order needs" : "can take this order"}: ` +
        `${choices.join(", ")}. Ask the User which one, then propose again with its name as portfolio.`,
      choices,
    };
  }
  const [only] = fit;
  return {
    ok: true,
    id: only.id,
    name: only.name,
    why: needsHeld
      ? `it is the User's one Linked Portfolio at ${broker.name} that holds what the order needs`
      : `it is the User's one Linked Portfolio at ${broker.name}`,
  };
}

/** Executes the propose_order tool call against one of the User's Linked Portfolios: a Pending Order, or why the order can't be proposed. */
export async function runProposeOrderTool(args: Record<string, unknown>, context: AiToolContext): Promise<ProposeOrderResult> {
  const { userId } = context;
  const { portfolio: named, broker: brokerArg, rationale, ...order } = args;
  const hasPortfolio = named !== undefined && named !== null && named !== "";
  const brokerName = typeof brokerArg === "string" && brokerArg.trim() !== "" ? brokerArg.trim() : undefined;
  if (!hasPortfolio && !brokerName) {
    return { ok: false, error: "portfolio (the Linked Portfolio's name or id) or broker (the Broker the User named) is required" };
  }
  let portfolio: unknown = named;
  let why: string | undefined;
  if (brokerName) {
    const broker = brokerNamed(brokerName);
    if (!broker) {
      const ids = brokerRegistry.list().map((b) => `${b.id} (${b.name})`);
      return { ok: false, error: `no Broker "${brokerName}" is installed; the Brokers are: ${ids.join(", ") || "none"}` };
    }
    const own = hasPortfolio ? ownPortfolio(userId, named) : undefined;
    if (hasPortfolio && !own) return { ok: false, error: `no Portfolio ${JSON.stringify(named)}: name one of the User's, or leave portfolio out` };
    if (own?.brokerId && own.brokerId !== broker.id) {
      return { ok: false, error: `${JSON.stringify(named)} is a Linked Portfolio at another Broker, not ${broker.name}: name one at ${broker.name}, or leave portfolio out` };
    }
    // A manual Portfolio named beside the Broker is only the one the User is looking at.
    if (!own?.brokerId) {
      const picked = await pickAtBroker(broker, order.legs, context);
      if (!picked.ok) return picked;
      portfolio = picked.id;
      why = picked.why;
    }
  }
  const result = proposePendingOrder(brokerRegistry, { userId, portfolio, order, rationale });
  if (!result.ok) {
    // Named a manual Portfolio with no Linked Portfolio to propose to: what linking one takes.
    const noLink = !brokerName && listLinkedPortfolios(brokerRegistry, [userId]).length === 0;
    const linkAccount = noLink ? await linkAccountHelp(context) : undefined;
    return { ok: false, error: result.error, ...(linkAccount ? { linkAccount } : {}) };
  }
  const po = result.pendingOrder;
  return {
    ok: true,
    pendingOrderId: po.id,
    portfolio: po.portfolioName,
    environment: po.environment,
    status: "pending",
    note:
      (why ? `Proposed to "${po.portfolioName}" because ${why}: tell the User it went there. ` : "") +
      "Held for the User to review and confirm in the Pending Orders widget; nothing was sent to the Broker.",
  };
}
