// Pure presentation mapping for GET /api/brokerage/etrade/status's response (issue #3)
// into the EtradeConnectionWidget's four display states. Kept separate from the widget
// component, like lib/creditSpreadRecommendation.ts, so this mapping is unit-testable
// without rendering JSX.

export type EtradeStatusResponse = {
  configured: boolean;
  status: "not_connected" | "pending" | "connected" | "expired";
  accountIdKey?: string;
};

export type EtradeConnectionState =
  | { kind: "not_configured" }
  | { kind: "not_connected" }
  | { kind: "pending" }
  | { kind: "connected"; accountIdKey: string }
  | { kind: "expired" };

/**
 * Maps the status response to one of five UI states. `configured: false` always wins
 * (there's no point showing a "Connect" button the user can't use even if a stale
 * link row somehow exists), matching the acceptance criteria's "missing/invalid
 * consumer key or secret produces a clear 'not configured' error" for the UI side.
 *
 * `"expired"` is distinct from `"not_connected"`: E*TRADE access tokens always expire
 * at midnight US Eastern regardless of activity, so a link connected on a prior day is
 * guaranteed dead, not just possibly stale -- the server reports this explicitly
 * (routes/etrade.ts's `isPastEtradeDailyExpiry`) rather than this app discovering it
 * only when some other E*TRADE call eventually fails.
 */
export function resolveEtradeConnectionState(status: EtradeStatusResponse): EtradeConnectionState {
  if (!status.configured) return { kind: "not_configured" };
  if (status.status === "connected") return { kind: "connected", accountIdKey: status.accountIdKey ?? "" };
  if (status.status === "expired") return { kind: "expired" };
  if (status.status === "pending") return { kind: "pending" };
  return { kind: "not_connected" };
}

/** Short human-readable label for the current state, shown as the widget's status pill. */
export function etradeConnectionLabel(state: EtradeConnectionState): string {
  switch (state.kind) {
    case "not_configured":
      return "Not configured";
    case "not_connected":
      return "Not connected";
    case "pending":
      return "Waiting for verification code";
    case "connected":
      return "Connected";
    case "expired":
      return "Expired — reconnect needed";
  }
}

/** CSS class for the status pill, reusing this codebase's existing dim/up/down
 * signal-coloring convention (see lib/api.ts's pctClass). */
export function etradeConnectionClass(state: EtradeConnectionState): "up" | "down" | "dim" {
  if (state.kind === "connected") return "up";
  if (state.kind === "not_configured" || state.kind === "expired") return "down";
  return "dim";
}
