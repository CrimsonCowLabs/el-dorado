// The AI assistant's propose_order Tool Call (ADR-0011, eodgooch/OpenTerminal#202). Per ADR-0002 and ADR-0011 the
// model never sends an order itself: it can only create a Pending Order, which the user edits,
// previews and confirms (or rejects) in the Pending Orders widget before anything reaches a
// Broker. This module deliberately reaches only proposePendingOrder: nothing here can preview,
// place, replace or cancel an order. Like a Plugin, it can't acknowledge an Order Preview's
// warnings (#26): the person confirming the Pending Order does that.
//
// Unlike propose_transaction, which works on the first Portfolio, it takes the Linked Portfolio
// explicitly, by name or id, and refuses a manual Portfolio.
import { BROKER_INSTRUMENT_TYPES, BROKER_ORDER_TYPES, BROKER_SESSIONS, BROKER_TIME_IN_FORCE } from "@crimsoncowlabs/el-dorado-plugin-api";
import { proposePendingOrder } from "../pendingOrders.js";
import { brokerRegistry } from "../plugins/brokers.js";
import type { ToolDef } from "./types.js";
import type { AiToolContext } from "./toolRegistry.js";

export const PROPOSE_ORDER_TOOL: ToolDef = {
  name: "propose_order",
  description:
    "Propose an order to the Broker of one of the user's Linked Portfolios. This does NOT send the order: it creates a " +
    "Pending Order that the user must review, preview and confirm (or reject) in the Pending Orders widget before " +
    "anything reaches the Broker. If the Broker's Order Preview has warnings, only the user, having read them, can send it. " +
    "Name the Linked Portfolio by its name or id; a manual Portfolio can't take orders. " +
    "An order is 1 Leg, or 2 to 4 option Legs at one net limit price that is a debit or a credit.",
  parameters: {
    type: "object",
    properties: {
      portfolio: { type: "string", description: "The Linked Portfolio's name or id." },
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
    required: ["portfolio", "legs", "type", "timeInForce"],
  },
};

export type ProposeOrderResult =
  | { ok: true; pendingOrderId: number; portfolio: string; environment: string | null; status: "pending"; note: string }
  | { ok: false; error: string };

/** Executes the propose_order tool call against one of the User's Linked Portfolios: a Pending Order, or why the order can't be proposed. */
export async function runProposeOrderTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<ProposeOrderResult> {
  if (args.portfolio === undefined || args.portfolio === null || args.portfolio === "") {
    return { ok: false, error: "portfolio (the Linked Portfolio's name or id) is required" };
  }
  const { portfolio, rationale, ...order } = args;
  const result = proposePendingOrder(brokerRegistry, { userId, portfolio, order, rationale });
  if (!result.ok) return { ok: false, error: result.error };
  const po = result.pendingOrder;
  return {
    ok: true,
    pendingOrderId: po.id,
    portfolio: po.portfolioName,
    environment: po.environment,
    status: "pending",
    note: "Held for the user to review and confirm in the Pending Orders widget; nothing was sent to the Broker.",
  };
}
