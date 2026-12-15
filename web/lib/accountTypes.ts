// Account Types (ADR-0019, #54) as the web app shows them: each type's name, the Taxable /
// Retirement / Other groups the Accounts page lists Portfolios under, and the grouping itself,
// kept free of React. The list of types is the Plugin API's, which the server checks against.

import { ACCOUNT_TYPES, type AccountType } from "@crimsoncowlabs/el-dorado-plugin-api";

export { ACCOUNT_TYPES, type AccountType };

/** The Account Type a new Portfolio starts as. */
export const DEFAULT_ACCOUNT_TYPE: AccountType = "taxable";

/** Each Account Type's name in the UI. */
export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  taxable: "Taxable",
  traditional_ira: "Traditional IRA",
  roth_ira: "Roth IRA",
  "401k": "401(k)",
  roth_401k: "Roth 401(k)",
  hsa: "HSA",
  "529": "529 plan",
  other: "Other",
};

export type AccountTypeGroupId = "taxable" | "retirement" | "other";

export type AccountTypeGroup = { id: AccountTypeGroupId; label: string; types: readonly AccountType[] };

/** The groups Account Types total under (ADR-0019), in the order the Accounts page lists them. */
export const ACCOUNT_TYPE_GROUPS: readonly AccountTypeGroup[] = [
  { id: "taxable", label: "Taxable", types: ["taxable"] },
  { id: "retirement", label: "Retirement", types: ["traditional_ira", "roth_ira", "401k", "roth_401k"] },
  { id: "other", label: "Other", types: ["hsa", "529", "other"] },
];

/** The group an Account Type totals under; a type this app doesn't know counts as Other. */
export function accountTypeGroupOf(type: string): AccountTypeGroupId {
  return ACCOUNT_TYPE_GROUPS.find((g) => (g.types as readonly string[]).includes(type))?.id ?? "other";
}

/** An Account Type's name, or the value itself for one this app doesn't know. */
export function accountTypeLabel(type: string): string {
  return ACCOUNT_TYPE_LABELS[type as AccountType] ?? type;
}

/**
 * Portfolios under their Account Type groups, in the groups' order (Taxable, Retirement, Other),
 * each group's Portfolios by Account Type in ACCOUNT_TYPES order, then as given. Every group is
 * there, empty or not, so a caller can show a group's subtotal whether it has Portfolios or not.
 */
export function groupByAccountType<P extends { accountType: string }>(
  portfolios: readonly P[]
): Array<AccountTypeGroup & { portfolios: P[] }> {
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
