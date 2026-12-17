// Account Types (ADR-0019, #54): what kind of real-world account a Portfolio is. The list itself
// is the Plugin API's (ACCOUNT_TYPES), since a Broker's account may name one; this module checks
// a value against it and guesses one from an account's label when the Broker doesn't say.
import { ACCOUNT_TYPES, type AccountType } from "@crimsoncowlabs/el-dorado-plugin-api";
import { z } from "zod";

export { ACCOUNT_TYPES, type AccountType };

export type AccountTypeGroupId = "taxable" | "retirement" | "other";

/** A group Account Types total under: its id, its name on the Accounts page, and its types. */
export type AccountTypeGroup = { id: AccountTypeGroupId; label: string; types: readonly AccountType[] };

/**
 * The groups Account Types total under (ADR-0019), in the Accounts page's order. The only copy:
 * the web app shows the groups GET /api/portfolios/values gives it (#112).
 */
export const ACCOUNT_TYPE_GROUPS: readonly AccountTypeGroup[] = [
  { id: "taxable", label: "Taxable", types: ["taxable"] },
  { id: "retirement", label: "Retirement", types: ["traditional_ira", "roth_ira", "401k", "roth_401k"] },
  { id: "other", label: "Other", types: ["hsa", "529", "other"] },
];

/** The group an Account Type totals under; a type this server doesn't know counts as Other. */
export function accountTypeGroupOf(type: string): AccountTypeGroupId {
  return ACCOUNT_TYPE_GROUPS.find((g) => (g.types as readonly string[]).includes(type))?.id ?? "other";
}

/**
 * Portfolios under their Account Type groups, in the groups' order (Taxable, Retirement, Other),
 * each group's Portfolios by Account Type in ACCOUNT_TYPES order, then as given. Every group is
 * there, empty or not, so the Accounts page can show a group's tile whether it has Portfolios or not.
 */
export function groupByAccountType<P extends { accountType: string }>(portfolios: readonly P[]): Array<AccountTypeGroup & { portfolios: P[] }> {
  const rank = (type: string) => {
    const i = (ACCOUNT_TYPES as readonly string[]).indexOf(type);
    return i === -1 ? ACCOUNT_TYPES.length : i;
  };
  return ACCOUNT_TYPE_GROUPS.map((group) => ({
    ...group,
    portfolios: portfolios
      .filter((p) => accountTypeGroupOf(p.accountType) === group.id)
      .map((p, i) => ({ p, i }))
      .sort((a, b) => rank(a.p.accountType) - rank(b.p.accountType) || a.i - b.i)
      .map(({ p }) => p),
  }));
}

/** The Account Type a Portfolio has unless one is chosen, and every Portfolio from before #54. */
export const DEFAULT_ACCOUNT_TYPE: AccountType = "taxable";

/** A request body's Account Type. */
export const accountTypeSchema = z.enum(ACCOUNT_TYPES as readonly [AccountType, ...AccountType[]]);

export function isAccountType(value: unknown): value is AccountType {
  return (ACCOUNT_TYPES as readonly unknown[]).includes(value);
}

/**
 * The Account Type a Broker account's label suggests (ADR-0019), for the link picker to offer
 * when the Broker doesn't say: "Roth 401(k)" is `roth_401k`, "Roth IRA" `roth_ira`, "401k"
 * `401k`, "IRA" `traditional_ira`, "HSA" `hsa`, "529" `529`, and anything else `taxable`. Only
 * whole words count, so "Irate" isn't an IRA and an account number ending in 529 isn't a 529.
 */
export function guessAccountType(label: string): AccountType {
  const roth = /\broth\b/i.test(label);
  if (/\b401\s*\(?k\)?(?![a-z])/i.test(label)) return roth ? "roth_401k" : "401k";
  if (/\bira\b/i.test(label)) return roth ? "roth_ira" : "traditional_ira";
  if (/\bhsa\b/i.test(label)) return "hsa";
  if (/\b529\b/.test(label)) return "529";
  return DEFAULT_ACCOUNT_TYPE;
}

/** Where a Broker account's Account Type came from: the Broker itself, or a guess from its label. */
export type AccountTypeSource = "broker" | "guess";

/**
 * A Broker account's Account Type: the one the Broker reports (Plugin API 2.5.0) when it is one
 * of ACCOUNT_TYPES, else a guess from its label, and which of the two it is.
 */
export function accountTypeOf(account: { name: string; accountType?: unknown }): {
  accountType: AccountType;
  accountTypeSource: AccountTypeSource;
} {
  if (isAccountType(account.accountType)) return { accountType: account.accountType, accountTypeSource: "broker" };
  return { accountType: guessAccountType(account.name), accountTypeSource: "guess" };
}
