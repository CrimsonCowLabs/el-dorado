// A Positions Import on the Accounts page (ADR-0024, #103), kept free of React: what the server's
// preview answers, and how the page says it. The server parses the file and plans every change;
// the page shows the plan, lets the owner choose where an unknown account goes, and applies it.
import { money } from "./accountBalances";
import type { AccountType } from "./accountTypes";

/** One adjusting Transaction the import would write. */
export type PlannedChange = {
  kind: "added" | "increased" | "decreased" | "closed";
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  from: number;
  to: number;
};

export type AccountPlan = {
  changes: PlannedChange[];
  cash: { from: number; to: number } | null;
  skipped: Array<{ symbol: string; description: string; reason: string }>;
};

/** Where an account goes: the Portfolio its number matches, one picked, or a new one. */
export type ImportTarget =
  | { kind: "matched"; portfolioId: number; name: string }
  | { kind: "existing"; portfolioId: number; name: string }
  | { kind: "create"; name: string; accountType: AccountType };

/** What an unknown account's choice sends. */
export type ImportChoice = { portfolioId: number } | { create: { name: string; accountType: AccountType } };

export type AccountPreview = {
  accountNumber: string;
  masked: string;
  accountName: string;
  target: ImportTarget;
  suggested: { name: string; accountType: AccountType };
  candidates: Array<{ id: number; name: string }>;
  refused: string | null;
  problem: string | null;
  plan: AccountPlan | null;
  noChanges: boolean;
};

/** What POST /api/portfolios/positions-import/preview answers. */
export type PositionsPreview = { broker: string; brokerLabel: string; fileDate: string; downloadedAt: string; accounts: AccountPreview[] };

/** What POST /api/portfolios/positions-import/apply answers. */
export type AppliedImport = { accountNumber: string; portfolioId: number; importId: number };
export type ApplyResponse = { applied: AppliedImport[]; preview: PositionsPreview };

/** A quantity as the file writes it: up to 6 decimals, no float noise, no trailing zeros. */
const qty = (n: number) => String(Math.round(n * 1e6) / 1e6);

/** One adjusting Transaction, as the preview lists it: "Buy 10 QZXA at $130.00 · 30 → 40". */
export function describePlannedChange(c: PlannedChange): string {
  const trade = `${c.side === "BUY" ? "Buy" : "Sell"} ${qty(c.quantity)} ${c.symbol} at ${money(c.price)}`;
  if (c.kind === "added") return `${trade} · new holding`;
  if (c.kind === "closed") return `${trade} · no longer in the file`;
  return `${trade} · ${qty(c.from)} → ${qty(c.to)}`;
}

const KIND_WORDS: Record<PlannedChange["kind"], string> = { added: "added", increased: "more", decreased: "fewer", closed: "closed" };

/** One line for an account: its changes counted by kind and its cash, "No changes", or why it is left out. */
export function accountSummary(account: AccountPreview): string {
  if (account.refused) return account.refused;
  if (account.problem) return account.problem;
  if (!account.plan || account.noChanges) return "No changes";
  const counts = (["added", "increased", "decreased", "closed"] as const)
    .map((kind) => [kind, account.plan!.changes.filter((c) => c.kind === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${n} ${KIND_WORDS[kind]}`);
  const cash = account.plan.cash ? [`cash ${money(account.plan.cash.from)} → ${money(account.plan.cash.to)}`] : [];
  return [...counts, ...cash].join(" · ");
}

/** The choice an account's target sends back; nothing for one its number already matches. */
export function choiceFor(target: ImportTarget): ImportChoice | undefined {
  if (target.kind === "existing") return { portfolioId: target.portfolioId };
  if (target.kind === "create") return { create: { name: target.name, accountType: target.accountType } };
  return undefined;
}

/** Whether Apply would do something: an account has changes, and no account's choice has a problem. */
export function readyToApply(preview: PositionsPreview): boolean {
  return preview.accounts.every((a) => a.problem === null) && preview.accounts.some((a) => a.plan !== null && !a.noChanges);
}

/** What Apply did: "Imported …0017 into Fidelity Rollover IRA, and …0025 into Brokerage." */
export function describeApplied(applied: readonly AppliedImport[], preview: PositionsPreview): string {
  if (applied.length === 0) return "Nothing to import: no account had changes.";
  const parts = applied.map((a) => {
    const account = preview.accounts.find((p) => p.accountNumber === a.accountNumber);
    return `${account?.masked ?? a.accountNumber} into ${account?.target.name ?? "its Portfolio"}`;
  });
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
  return `Imported ${list}.`;
}
