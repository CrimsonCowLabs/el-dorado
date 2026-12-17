// A Positions Import against terminal.db (ADR-0024, #103): previewing what a positions file would
// change in each of its accounts' manual Portfolios, applying it all at once, and undoing an
// account's latest import. The file is the source of truth for the accounts it lists, and for
// nothing else: no other Portfolio is touched.
//
// Each account is matched to a Portfolio by the broker's account number stored on it
// (portfolios.broker_account_number). One not seen before goes where the owner chooses (a
// `Choice`): a manual Portfolio of theirs, or a new one, by default named from the file with its
// Account Type guessed from the account's name. A file older than the account's latest import is
// refused; the same file again plans no changes, and applying it writes and records nothing.
//
// The service takes its database and its record of imports (openPositionsImportService), and
// writes through the modules that own what it changes (#111): Portfolios through portfolios.ts,
// Transactions through ledgerWrites.ts, the Cash Balance through cashBalance.ts. What a Portfolio
// holds comes from positions.ts, and a holding's last known price from lastKnownPrice.ts, as the
// Daily Valuation job's does.
import type Database from "better-sqlite3";
import { guessAccountType, type AccountType } from "../accountTypes.js";
import { restoreCashBalance, setCashBalance } from "../cashBalance.js";
import { openDailyValuationStore, type DailyValuationStore } from "../dailyValuationStore.js";
import { lastKnownPrice } from "../lastKnownPrice.js";
import { deleteImportTransactions, insertImportTransaction } from "../ledgerWrites.js";
import { isLinkedPortfolio } from "../linkedPortfolios.js";
import { createPortfolio, setBrokerAccountNumber, usersPortfolioAccounts } from "../portfolios.js";
import { portfolioCashAndLink, portfolioHoldings, type SingleLegPosition } from "../positions.js";
import { parsePositionsFile, POSITIONS_PARSERS, type PositionsAccount, type PositionsFile } from "./parsers.js";
import { noChanges, reconcileAccount, type AccountPlan, type Held } from "./reconcile.js";
import { openPositionsImportStore, type PositionsImportStore } from "./store.js";

/** Where the owner wants an account the Portfolios don't know yet to go. */
export type Choice = { portfolioId: number } | { create: { name: string; accountType: AccountType } };

/** Where an account goes: the Portfolio its number matches, one the owner picked, or a new one. */
export type Target =
  | { kind: "matched"; portfolioId: number; name: string }
  | { kind: "existing"; portfolioId: number; name: string }
  | { kind: "create"; name: string; accountType: AccountType };

export type AccountPreview = {
  accountNumber: string;
  /** The account number as shown: its last 4 characters. */
  masked: string;
  accountName: string;
  target: Target;
  /** A new Portfolio's name and Account Type, as the file suggests them. */
  suggested: { name: string; accountType: AccountType };
  /** The manual Portfolios an unknown account could go into: not linked, and matching no other account. */
  candidates: Array<{ id: number; name: string }>;
  /** Why this account won't be imported from this file (an older file, a short in its Portfolio), or null. */
  refused: string | null;
  /** Why the owner's choice can't be used (a Linked Portfolio, a name taken), or null. Apply refuses while any account has one. */
  problem: string | null;
  /** The changes, or null when refused or the choice has a problem. */
  plan: AccountPlan | null;
  noChanges: boolean;
};

export type Preview = { broker: string; brokerLabel: string; fileDate: string; downloadedAt: string; accounts: AccountPreview[] };

export type ApplyResult =
  | { ok: true; preview: Preview; applied: Array<{ accountNumber: string; portfolioId: number; importId: number }> }
  | { ok: false; status: 409; error: string; preview: Preview };

export type UndoResult = { ok: true; portfolioId: number; removed: number } | { ok: false; status: 404 | 409; error: string };

/** The last 4 characters of an account number, after an ellipsis. */
export const maskAccountNumber = (number: string) => `…${number.slice(-4)}`;

/** A broker's name, as its parser gives it: "Fidelity". */
const brokerLabel = (broker: string) => POSITIONS_PARSERS.find((p) => p.broker === broker)?.label ?? broker;

/** A new Portfolio's name for an account: the broker's name and the account's, kept within 64 characters. */
const suggestedName = (file: PositionsFile, account: PositionsAccount) =>
  `${brokerLabel(file.broker)} ${account.name || maskAccountNumber(account.number)}`.trim().slice(0, 64);

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });

/**
 * The stocks and funds a manual Portfolio holds, as reconciling compares them, from the Positions
 * module: the long ones to reconcile, and the short ones, which a positions file can't reconcile
 * (its parser takes a quantity of 0 or less for no holding, and reconciling only brings long
 * holdings to the file's).
 */
function equitiesHeld(portfolioId: number): { long: Held[]; short: SingleLegPosition[] } {
  const stocks = (portfolioHoldings(portfolioId)?.positions ?? []).filter((p): p is SingleLegPosition => p.instrumentType === "EQUITY");
  return {
    long: stocks.filter((p) => p.quantity > 0).map((p) => ({ symbol: p.symbol, quantity: p.quantity, totalCost: p.quantity * p.avgCost })),
    short: stocks.filter((p) => p.quantity < 0),
  };
}

/** Why an account's Portfolio holding `shorts` is refused: each short named, with what to do. */
const shortsRefused = (name: string, shorts: SingleLegPosition[]) =>
  `${name} holds a short of ${shorts.map((p) => `${p.symbol} (${p.quantity})`).join(", ")}: a positions file lists only what's held long, ` +
  "so it can't be reconciled while that is open. Close the short by hand first.";

/**
 * A Positions Import service on `db`, with `store` its record of imports and `valuations` the
 * Daily Valuations a holding's last known price falls back on (both opened on `db` by default).
 * Every write it makes goes through the modules that own them, on the server's terminal.db: `db`
 * must be that database.
 */
export function openPositionsImportService({
  db,
  store = openPositionsImportStore(db),
  valuations = openDailyValuationStore(db),
}: {
  db: Database.Database;
  store?: PositionsImportStore;
  valuations?: Pick<DailyValuationStore, "lastEquityPrice">;
}) {
  const priceSources = { importedPrice: store.lastImportedPrice, store: valuations };

  /** Plans every account of `file` for the User, with their choices for unknown accounts. Reads only. */
  function plan(userId: number, file: PositionsFile, choices: Record<string, Choice>): Preview {
    const portfolios = usersPortfolioAccounts(userId);
    const byNumber = new Map(portfolios.filter((p) => p.brokerAccountNumber !== null).map((p) => [p.brokerAccountNumber as string, p]));
    const candidates = portfolios.filter((p) => p.brokerAccountNumber === null && !isLinkedPortfolio(p.id)).map((p) => ({ id: p.id, name: p.name }));
    const picked = new Map<number, string>();
    const names = new Set(portfolios.map((p) => p.name.toLowerCase()));

    const accounts = file.accounts.map((account): AccountPreview => {
      const suggested = { name: suggestedName(file, account), accountType: guessAccountType(account.name) };
      const matched = byNumber.get(account.number);
      const choice = choices[account.number];
      let target: Target;
      let problem: string | null = null;
      if (matched) target = { kind: "matched", portfolioId: matched.id, name: matched.name };
      else if (choice && "portfolioId" in choice) {
        const p = portfolios.find((q) => q.id === choice.portfolioId);
        target = { kind: "existing", portfolioId: choice.portfolioId, name: p?.name ?? "" };
        if (!p) problem = "That Portfolio doesn't exist.";
        else if (isLinkedPortfolio(p.id)) problem = `${p.name} is a Linked Portfolio: its Broker is its source of truth, so a positions file can't change it.`;
        else if (p.brokerAccountNumber !== null) problem = `${p.name} already matches account ${maskAccountNumber(p.brokerAccountNumber)}.`;
        else if (picked.has(p.id)) problem = `${p.name} is already chosen for account ${picked.get(p.id)}.`;
        else picked.set(p.id, maskAccountNumber(account.number));
      } else {
        const create = choice && "create" in choice ? { name: choice.create.name.trim(), accountType: choice.create.accountType } : suggested;
        target = { kind: "create", ...create };
        if (create.name === "") problem = "Give the new Portfolio a name.";
        else if (names.has(create.name.toLowerCase())) problem = `A Portfolio named ${create.name} already exists: pick it, or another name.`;
        else names.add(create.name.toLowerCase());
      }

      const base = { accountNumber: account.number, masked: maskAccountNumber(account.number), accountName: account.name, target, suggested, candidates };
      const refuse = (refused: string): AccountPreview => ({ ...base, refused, problem: null, plan: null, noChanges: false });
      if (target.kind === "matched" && isLinkedPortfolio(target.portfolioId)) {
        return refuse(`${target.name} is now a Linked Portfolio: its Broker is its source of truth.`);
      }
      const latest = store.latestForAccount(userId, account.number);
      if (latest && file.downloadedAt < latest.downloadedAt) {
        return refuse(`This file is older than this account's latest import (${day(latest.fileDate)}).`);
      }
      if (problem !== null) return { ...base, refused: null, problem, plan: null, noChanges: false };

      const portfolioId = target.kind === "create" ? null : target.portfolioId;
      const held = portfolioId === null ? { long: [], short: [] } : equitiesHeld(portfolioId);
      if (held.short.length > 0) return refuse(shortsRefused(target.name, held.short));
      const accountPlan = reconcileAccount({
        rows: account.rows,
        held: held.long,
        cash: portfolioId === null ? 0 : (portfolioCashAndLink(portfolioId)?.cash ?? 0),
        lastKnownPrice: (symbol) => (portfolioId === null ? null : lastKnownPrice(priceSources, portfolioId, symbol, file.date)),
      });
      return { ...base, refused: null, problem: null, plan: accountPlan, noChanges: noChanges(accountPlan) };
    });
    return { broker: file.broker, brokerLabel: brokerLabel(file.broker), fileDate: file.date, downloadedAt: file.downloadedAt, accounts };
  }

  return {
    /** What a positions file would change, account by account. Throws PositionsFileError for a file it can't read. */
    preview(userId: number, text: string, choices: Record<string, Choice> = {}): Preview {
      return plan(userId, parsePositionsFile(text), choices);
    },

    /**
     * Applies a positions file at once, in one database transaction: each account with changes, and
     * not refused, gets its Portfolio (made if chosen so, its account number stored), its adjusting
     * Transactions dated the file's download time, its Cash Balance, and a record of the import. An
     * account with no changes is skipped and records nothing. Refused (409) while any account's choice
     * has a problem, writing nothing. Throws PositionsFileError for a file it can't read.
     */
    apply(userId: number, text: string, choices: Record<string, Choice> = {}): ApplyResult {
      const file = parsePositionsFile(text);
      return db.transaction((): ApplyResult => {
        const preview = plan(userId, file, choices);
        const problems = preview.accounts.filter((a) => a.problem !== null);
        if (problems.length > 0) return { ok: false, status: 409, error: problems.map((a) => `${a.masked}: ${a.problem}`).join(" "), preview };
        const applied: Array<{ accountNumber: string; portfolioId: number; importId: number }> = [];
        for (const account of preview.accounts) {
          if (account.plan === null || account.noChanges) continue;
          const rows = file.accounts.find((a) => a.number === account.accountNumber)?.rows ?? [];
          let portfolioId: number;
          if (account.target.kind === "create") {
            portfolioId = createPortfolio(userId, { name: account.target.name, accountType: account.target.accountType, brokerAccountNumber: account.accountNumber });
          } else {
            portfolioId = account.target.portfolioId;
            setBrokerAccountNumber(portfolioId, account.accountNumber);
          }
          const before = portfolioCashAndLink(portfolioId);
          const importId = store.insert({
            portfolioId,
            broker: file.broker,
            accountNumber: account.accountNumber,
            accountName: account.accountName,
            fileDate: file.date,
            downloadedAt: file.downloadedAt,
            rows,
            plan: account.plan,
            cashBefore: account.plan.cash && before ? { cash: before.cash, at: before.cashAsOf } : null,
          });
          for (const c of account.plan.changes) {
            insertImportTransaction(portfolioId, { symbol: c.symbol, side: c.side, quantity: c.quantity, price: c.price, executed_at: file.downloadedAt }, importId);
          }
          if (account.plan.cash) setCashBalance(portfolioId, account.plan.cash.to, file.downloadedAt);
          applied.push({ accountNumber: account.accountNumber, portfolioId, importId });
        }
        return { ok: true, preview, applied };
      })();
    },

    /**
     * Undoes an import, which must be its Portfolio's latest not undone: deletes every Transaction it
     * wrote, puts back the Cash Balance it replaced (unless the owner has set it since), and marks it
     * undone. Undoing a Portfolio's only import left also forgets its account number, so the account
     * is matched afresh next time; a Portfolio the import created is kept. 404 for no such import of
     * the User's; 409 for one already undone or not the latest.
     */
    undo(userId: number, importId: number, now = new Date()): UndoResult {
      return db.transaction((): UndoResult => {
        const record = store.get(importId);
        if (!record || store.userOf(importId) !== userId) return { ok: false, status: 404, error: "no such Positions Import" };
        if (record.undoneAt !== null) return { ok: false, status: 409, error: "this import is already undone" };
        const latest = store.latestFor(record.portfolioId);
        if (latest?.id !== importId) return { ok: false, status: 409, error: "only this Portfolio's latest positions import can be undone" };
        const removed = deleteImportTransactions(record.portfolioId, importId);
        if (record.cashBefore) restoreCashBalance(record.portfolioId, record.cashBefore, record.downloadedAt);
        store.markUndone(importId, now.toISOString());
        if (store.latestFor(record.portfolioId) === null) setBrokerAccountNumber(record.portfolioId, null);
        return { ok: true, portfolioId: record.portfolioId, removed };
      })();
    },

    /**
     * A stock's or fund's last price in the Portfolio's latest import dated on or before `onOrBefore`
     * that lists it priced: the first source of its last known price (lastKnownPrice.ts).
     */
    lastImportedPrice(portfolioId: number, symbol: string, onOrBefore: string): number | null {
      return store.lastImportedPrice(portfolioId, symbol, onOrBefore);
    },

    /** The day each of the User's Portfolios' first import landed, which the Accounts chart marks ("… added"). */
    importMarks(userId: number): Array<{ portfolioId: number; date: string; label: string }> {
      return store.firstImports(userId).map(({ portfolioId, date, name }) => ({ portfolioId, date, label: `${name} added` }));
    },

    /** A Portfolio's broker account (masked) and latest import not undone, for the Portfolios list; null for one with no account number. */
    portfolioImportInfo(portfolio: { id: number; broker_account_number: string | null }): {
      account: string;
      latest: { id: number; fileDate: string } | null;
    } | null {
      if (portfolio.broker_account_number === null) return null;
      const latest = store.latestFor(portfolio.id);
      return { account: maskAccountNumber(portfolio.broker_account_number), latest: latest && { id: latest.id, fileDate: latest.fileDate } };
    },
  };
}

export type PositionsImportService = ReturnType<typeof openPositionsImportService>;
