// Account Types (ADR-0019, #54) as the web app shows them: each type's name, kept free of React.
// The list of types is the Plugin API's, which the server checks against. The Taxable /
// Retirement / Other groups they total under are the server's alone (server/src/accountTypes.ts):
// the Accounts page shows the groups GET /api/portfolios/values gives it (#112).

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
