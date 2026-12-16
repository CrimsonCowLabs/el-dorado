// The Accounts page's Portfolio table (#97), kept free of React: what each row's lamp says and
// how its cash's age reads.

import type { PortfolioValue } from "./accountBalances";

/**
 * A Portfolio row's lamp, by the Two Lamps Rule: lit amber when AI proposals (Pending Actions)
 * are waiting on it, `unknown` (Amber Glass held dim, claiming nothing) when its value couldn't
 * load, unlit otherwise. There is no red: a Linked Portfolio has no "sync failed" state.
 */
export type PortfolioLamp = "lit" | "unknown" | "unlit";

export function portfolioLamp({
  proposals,
  value,
  valuesFailed,
}: {
  /** How many Pending Actions wait on the Portfolio. */
  proposals: number;
  /** Its value, null while unknown. */
  value: PortfolioValue | null;
  /** Whether asking for the Portfolios' values failed. */
  valuesFailed: boolean;
}): PortfolioLamp {
  if (proposals > 0) return "lit";
  if (value === null && valuesFailed) return "unknown";
  return "unlit";
}

/**
 * How old a Portfolio's cash is: a Linked one's "synced …" from its Broker's last sync ("not
 * synced yet" when never; "—" while its value is unknown, as that is where the sync is told), a
 * manual one's "set …" ("never set" when never), each time put by `when`.
 */
export function cashAsOfText(
  portfolio: { linked: boolean; cashUpdatedAt: string | null },
  value: PortfolioValue | null,
  when: (iso: string) => string
): string {
  if (portfolio.linked) {
    if (value === null) return "—";
    return value.cashAsOf ? `synced ${when(value.cashAsOf)}` : "not synced yet";
  }
  return portfolio.cashUpdatedAt ? `set ${when(portfolio.cashUpdatedAt)}` : "never set";
}

/**
 * A figure parted at its cents: its whole dollars, its cents (".10", or "" when it has none), and
 * what follows them (a change's arrow). The narrowest Portfolio table drops the cents, so a large
 * value still fits on a phone (#100); the chart, tiles and Edit panel keep them.
 */
export function centsApart(figure: string): [whole: string, cents: string, rest: string] {
  const m = /^(.*?)(\.\d+)(.*)$/.exec(figure);
  return m ? [m[1], m[2], m[3]] : [figure, "", ""];
}
