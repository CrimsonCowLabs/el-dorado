// Importing a statement on the Accounts page (ADR-0019, #59): the turn the AI panel sends for a
// statement the user loaded, as a screenshot the Vision Model reads or as pasted text, into the
// manual Portfolio they chose. The AI answers with propose_statement_import, whose Pending Actions
// (opening Transactions and a SET_CASH) the user then confirms or rejects; nothing is written first.

import type { Portfolio } from "./linkedPortfolio";

/** The Portfolios a statement can go into: manual ones, since a Linked Portfolio's come from its Broker. */
export function importablePortfolios<P extends Pick<Portfolio, "link">>(portfolios: readonly P[]): P[] {
  return portfolios.filter((p) => p.link === null);
}

/** The chat turn asking the AI to import a statement into `portfolio`: `text` pasted, or else the screenshot sent with it. */
export function statementImportTurn(portfolio: Pick<Portfolio, "id" | "name">, text: string): string {
  const statement = text.trim();
  return [
    `Import this statement into my Portfolio "${portfolio.name}" (id ${portfolio.id}) with propose_statement_import: ` +
      "each holding as an opening Transaction on the statement date at its cost basis, and its cash as the Cash Balance. " +
      "Then tell me what you proposed and anything you left out.",
    statement ? `Statement:\n${statement}` : "The statement is in the attached screenshot.",
  ].join("\n\n");
}
