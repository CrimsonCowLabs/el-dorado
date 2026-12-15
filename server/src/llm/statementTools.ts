// Importing a statement as Pending Actions (ADR-0019, #59): the AI reads a statement, from a
// screenshot through the Vision Model or from pasted text, and proposes what it shows for the
// manual Portfolio the user chose. Each holding with no trade history in that Portfolio becomes an
// opening BUY, dated on the statement date at its cost basis, and the cash becomes a SET_CASH. Like
// every AI ledger write (ADR-0002) nothing is written until the user confirms each one, and a Linked
// Portfolio, whose Transactions and cash come from its Broker, is refused.
import { z } from "zod";
import { db } from "../db.js";
import { txSchema, type Tx } from "../schemas/transaction.js";
import { isLinkedPortfolio } from "../linkedPortfolios.js";
import { cashBalanceSchema } from "../cashBalance.js";
import { findNamedPortfolio, insertPendingAction } from "./transactionTools.js";
import type { ToolDef } from "./types.js";
import type { AiToolContext } from "./toolRegistry.js";

/** Why importing a statement into a Linked Portfolio is refused. */
export const LINKED_PORTFOLIO_IMPORT =
  "this is a Linked Portfolio: its Transactions and cash come from its Broker, so a statement can't be imported into it";

export const PROPOSE_STATEMENT_IMPORT_TOOL: ToolDef = {
  name: "propose_statement_import",
  description:
    "Import a brokerage statement (read from a screenshot or pasted text) into one manual Portfolio the user " +
    "chose. Each holding becomes an opening Transaction dated on the statement date at its cost basis (a BUY, " +
    "or a SELL for a short holding given as a negative quantity), unless the Portfolio already has trade history " +
    "for it, and the cash becomes the Portfolio's Cash Balance. This does NOT write anything: it creates Pending " +
    "Actions the user confirms or rejects on the Accounts page. Send every holding in one call. Refused for a " +
    "Linked Portfolio. Ask the user which Portfolio, or for the statement date, if neither the user nor the " +
    "statement says.",
  parameters: {
    type: "object",
    properties: {
      portfolio: { type: "string", description: "The manual Portfolio's name or id." },
      statement_date: { type: "string", description: "The date the statement is as of, YYYY-MM-DD." },
      holdings: {
        type: "array",
        description: "Every holding on the statement.",
        items: {
          type: "object",
          properties: {
            symbol: { type: "string", description: "Ticker symbol (the underlying's for an option)." },
            quantity: { type: "number", description: "Shares, or contracts for an option; negative for a short holding." },
            average_cost: {
              type: "number",
              description:
                "Cost basis per share, or the per-share premium for an option. If the statement gives only a total " +
                "cost basis, divide it by the quantity (and by 100 for an option).",
            },
            instrument_type: { type: "string", enum: ["EQUITY", "OPTION"], description: "Defaults to EQUITY." },
            option_type: { type: "string", enum: ["CALL", "PUT"], description: "Required for an OPTION." },
            strike: { type: "number", description: "Required for an OPTION." },
            expiration: { type: "string", description: "YYYY-MM-DD. Required for an OPTION." },
          },
          required: ["symbol", "quantity", "average_cost"],
        },
      },
      cash: { type: "number", description: "The statement's uninvested cash in dollars, negative for a margin debit. Omit if it shows none." },
    },
    required: ["portfolio", "statement_date", "holdings"],
  },
};

const statementDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "statement_date must be YYYY-MM-DD")
  .refine((d) => {
    // An out-of-range day such as 02-30 rolls over to another date rather than failing to parse.
    const at = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().startsWith(d);
  }, "statement_date is not a real date");

/** A zod failure as one line, each issue led by the field it is about. */
const describeIssues = (error: z.ZodError, whole: string) =>
  error.issues.map((i) => `${i.path.join(".") || whole}: ${i.message}`).join("; ");

const holdingSchema = z.object({
  symbol: z.string(),
  quantity: z.number().finite().refine((q) => q !== 0, "quantity can't be 0"),
  average_cost: z.number().finite().nonnegative(),
  instrument_type: z.enum(["EQUITY", "OPTION"]).optional(),
  option_type: z.enum(["CALL", "PUT"]).nullable().optional(),
  strike: z.number().nullable().optional(),
  expiration: z.string().nullable().optional(),
});

type Holding = z.infer<typeof holdingSchema>;

/**
 * When an opening Transaction is dated: noon UTC on the statement date, which is the same date on
 * the ET trading-day clock and when shown in any US time zone (a bare date would read as the day
 * before there).
 */
export function openingExecutedAt(statementDate: string): string {
  return `${statementDate}T12:00:00.000Z`;
}

/** The opening Transaction for a holding on a statement, validated as manual entry is, or why it can't be one. */
export function openingTransaction(holding: Holding, statementDate: string): { ok: true; tx: Tx } | { ok: false; error: string } {
  const parsed = txSchema.safeParse({
    symbol: holding.symbol.trim(),
    side: holding.quantity > 0 ? "BUY" : "SELL",
    quantity: Math.abs(holding.quantity),
    price: holding.average_cost,
    executed_at: openingExecutedAt(statementDate),
    instrument_type: holding.instrument_type ?? "EQUITY",
    option_type: holding.option_type,
    strike: holding.strike,
    expiration: holding.expiration,
  });
  if (!parsed.success) return { ok: false, error: describeIssues(parsed.error, "holding") };
  return { ok: true, tx: parsed.data };
}

/** One instrument, as a Position is keyed: by symbol for an EQUITY, else by symbol, option type, strike and expiration. */
type InstrumentKey = Pick<Tx, "symbol" | "instrument_type" | "option_type" | "strike" | "expiration">;

const sameInstrument = (a: InstrumentKey, b: InstrumentKey) =>
  a.symbol.toUpperCase() === b.symbol.toUpperCase() &&
  a.instrument_type === b.instrument_type &&
  (a.instrument_type !== "OPTION" || (a.option_type === b.option_type && a.strike === b.strike && a.expiration === b.expiration));

const describeInstrument = (t: InstrumentKey) =>
  t.instrument_type === "OPTION" ? `${t.symbol} ${t.expiration} ${t.strike} ${t.option_type}` : t.symbol;

/** What an imported statement proposed for its Portfolio. */
export type StatementImportProposal = {
  ok: true;
  portfolio: string;
  statementDate: string;
  /** The opening Transactions proposed, one Pending Action each. */
  proposed: Array<{ pendingActionId: number; instrument: string; side: "BUY" | "SELL"; quantity: number; price: number }>;
  /** Holdings left out, and why: trade history already in the Portfolio, or an opening one already proposed. */
  skipped: Array<{ instrument: string; reason: string }>;
  /** The SET_CASH Pending Action for the statement's cash, when it gave one. */
  cash: { pendingActionId: number; cash: number } | null;
};

export type StatementImportResult = StatementImportProposal | { ok: false; error: string };

/**
 * Executes the propose_statement_import tool call (#59). Checks every holding first, so a statement
 * with one bad line proposes nothing, then creates its Pending Actions together.
 */
export async function runProposeStatementImportTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<StatementImportResult> {
  const found = findNamedPortfolio(userId, args.portfolio);
  if (!found.ok) return found;
  if (isLinkedPortfolio(found.id)) return { ok: false, error: LINKED_PORTFOLIO_IMPORT };

  const date = statementDateSchema.safeParse(args.statement_date);
  if (!date.success) return { ok: false, error: date.error.issues[0]?.message ?? "statement_date must be YYYY-MM-DD" };
  const statementDate = date.data;

  if (!Array.isArray(args.holdings)) return { ok: false, error: "holdings must be a list (empty when the statement holds only cash)" };
  let cash: number | null = null;
  if (args.cash !== undefined && args.cash !== null) {
    const parsedCash = cashBalanceSchema.safeParse(args.cash);
    if (!parsedCash.success) return { ok: false, error: "cash must be a number of dollars" };
    cash = parsedCash.data;
  }

  const openings: Tx[] = [];
  const errors: string[] = [];
  args.holdings.forEach((raw, i) => {
    const holding = holdingSchema.safeParse(raw);
    const opening = holding.success ? openingTransaction(holding.data, statementDate) : null;
    if (!holding.success) errors.push(`holding ${i + 1}: ${describeIssues(holding.error, "holding")}`);
    else if (opening && !opening.ok) errors.push(`holding ${i + 1} (${holding.data.symbol}): ${opening.error}`);
    else if (opening?.ok) openings.push(opening.tx);
  });
  if (errors.length) return { ok: false, error: `nothing was proposed. ${errors.join(". ")}` };
  if (openings.length === 0 && cash === null) return { ok: false, error: "the statement has no holdings and no cash to propose" };

  const traded = db
    .prepare("SELECT symbol, instrument_type, option_type, strike, expiration FROM transactions WHERE portfolio_id = ?")
    .all(found.id) as InstrumentKey[];
  const alreadyProposed = (
    db.prepare("SELECT payload FROM pending_actions WHERE portfolio_id = ? AND operation = 'ADD' AND status = 'pending'").all(found.id) as Array<{
      payload: string;
    }>
  ).map((r) => JSON.parse(r.payload) as InstrumentKey);

  const proposed: StatementImportProposal["proposed"] = [];
  const skipped: StatementImportProposal["skipped"] = [];
  let cashProposal: StatementImportProposal["cash"] = null;
  db.transaction(() => {
    for (const tx of openings) {
      const instrument = describeInstrument(tx);
      if (traded.some((t) => sameInstrument(t, tx))) skipped.push({ instrument, reason: "the Portfolio already has trade history for it" });
      else if (alreadyProposed.some((t) => sameInstrument(t, tx))) skipped.push({ instrument, reason: "an opening Transaction for it is already pending" });
      else {
        const pendingActionId = insertPendingAction(found.id, "ADD", null, tx);
        // Two lines of one statement for the same instrument would otherwise both be proposed.
        alreadyProposed.push(tx);
        proposed.push({ pendingActionId, instrument, side: tx.side, quantity: tx.quantity, price: tx.price });
      }
    }
    if (cash !== null) cashProposal = { pendingActionId: insertPendingAction(found.id, "SET_CASH", null, { cash }), cash };
  })();

  return { ok: true, portfolio: found.name, statementDate, proposed, skipped, cash: cashProposal };
}
