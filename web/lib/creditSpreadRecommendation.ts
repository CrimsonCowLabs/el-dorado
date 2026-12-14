// Pure presentation mapping for a Credit Spread Position's management
// recommendation (issue eodgooch/OpenTerminal#92's RecommendedAction, issue eodgooch/OpenTerminal#93's per-row display).
// Kept separate from PortfolioWidget.tsx, like creditSpreadPnl.ts, so this
// mapping is unit-testable without rendering JSX.
export type RecommendedAction = "CLOSE" | "ROLL" | "LET_EXPIRE" | "HOLD";

/** Human-readable label for a recommendation. Only LET_EXPIRE differs from
 * its raw enum value (a space instead of the underscore). */
export function recommendationLabel(recommendation: RecommendedAction): string {
  if (recommendation === "LET_EXPIRE") return "LET EXPIRE";
  return recommendation;
}

/** CSS class for a recommendation, reusing this codebase's existing
 * dim/up/down signal-coloring convention (see lib/api.ts's pctClass):
 *   CLOSE -> "up" (a positive action -- profit target hit)
 *   ROLL -> "down" (urgent -- risk has risen)
 *   LET_EXPIRE / HOLD -> "dim" (no action needed right now) */
export function recommendationClass(recommendation: RecommendedAction): "up" | "down" | "dim" {
  if (recommendation === "CLOSE") return "up";
  if (recommendation === "ROLL") return "down";
  return "dim";
}
