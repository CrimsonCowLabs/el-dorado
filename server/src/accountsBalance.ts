// The Accounts page's balance (#112): one priced snapshot of a User's Portfolios that its selector
// tiles (Balance, Taxable, Retirement, Other), its Portfolio table and its Holdings all read, so a
// tile's value is its Holdings' total by construction rather than by two endpoints agreeing. The
// server alone groups Portfolios by Account Type (accountTypes.ts); the web app shows the groups.
import { groupByAccountType, type AccountTypeGroupId } from "./accountTypes.js";
import { holdings, type Holdings } from "./holdings.js";
import { pricedPortfolios } from "./livePortfolioValues.js";
import { portfolioValue, type PortfolioValue } from "./portfolioValues.js";

/** One Account Type group's tile: its value, its Portfolios in the page's order, and its Holdings. */
export interface BalanceGroup {
  id: AccountTypeGroupId;
  /** Its name on the Accounts page: "Taxable", "Retirement" or "Other". */
  label: string;
  /** Its tile's value: its Holdings' total, which is its Portfolios' values summed. */
  total: number;
  /** Its Portfolios, by Account Type, then oldest first. Empty for a group with none. */
  portfolioIds: number[];
  holdings: Holdings;
}

/** GET /api/portfolios/values: the balance and its Holdings, every group's, and every Portfolio's value. */
export interface AccountsBalance {
  /** The Balance tile's value: its Holdings' total, every Portfolio's value summed. */
  total: number;
  holdings: Holdings;
  /** Taxable, Retirement and Other, in that order, empty ones included. */
  groups: BalanceGroup[];
  /** Each Portfolio's value, in the order given. */
  portfolios: PortfolioValue[];
}

/**
 * The balance of `list`, priced once. Linked Portfolios are synced from their Brokers first
 * (keeping their last sync when one can't be reached), and the tiles and Holdings both read that
 * one sync: the Accounts page asks for this once a minute, and nothing else on it syncs.
 */
export async function accountsBalance(list: ReadonlyArray<{ id: number; name: string; accountType: string }>): Promise<AccountsBalance> {
  const { portfolios, prices } = await pricedPortfolios(list);
  const all = holdings(portfolios, prices);
  return {
    total: all.total,
    holdings: all,
    groups: groupByAccountType(portfolios).map((group) => {
      const its = holdings(group.portfolios, prices);
      return { id: group.id, label: group.label, total: its.total, portfolioIds: group.portfolios.map((p) => p.id), holdings: its };
    }),
    portfolios: portfolios.map((p) => portfolioValue(p, prices)),
  };
}
