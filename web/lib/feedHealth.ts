// The TopBar's feeds lamp (components/FeedsLamp.tsx): GET /api/status's providers summed up as
// one state, kept free of React so it can be tested without a DOM.
import type { ProviderStatus } from "./status";

export type FeedHealth = {
  /** "connecting" before any provider has answered or failed; "healthy" when none is failing;
   * "degraded" when at least one is. */
  state: "connecting" | "healthy" | "degraded";
  /** Providers not failing that have answered at least once. */
  healthy: number;
  /** Providers that have been called. */
  total: number;
  /** The lamp's colour class (globals.css): dim, up or amber. */
  className: string;
  /** What a screen reader hears for the lamp, e.g. "Feeds: 2 of 3 healthy". */
  label: string;
};

/**
 * Whether a provider is failing now: its last call failed. Without `lastFailure` (an API from
 * before it was added) it is failing when it has failed and never answered.
 */
export function providerFailing(p: ProviderStatus): boolean {
  if (p.failed === 0) return false;
  if (!p.lastSuccess) return true;
  return !!p.lastFailure && p.lastFailure > p.lastSuccess;
}

/** Whether a provider is healthy: it has answered, and its last call didn't fail. */
export function providerHealthy(p: ProviderStatus): boolean {
  return p.ok > 0 && !providerFailing(p);
}

export function feedHealth(providers: ProviderStatus[] | undefined): FeedHealth {
  const all = providers ?? [];
  const healthy = all.filter(providerHealthy).length;
  const failing = all.filter(providerFailing).length;
  const total = all.length;
  const label = `Feeds: ${healthy} of ${total} healthy`;
  if (failing > 0) return { state: "degraded", healthy, total, className: "amber", label };
  if (healthy > 0) return { state: "healthy", healthy, total, className: "up", label };
  return { state: "connecting", healthy, total, className: "dim", label: "Feeds: connecting…" };
}

/** The inline list beside the lamp on a wide screen, as the TopBar showed feeds before the lamp:
 * each healthy provider and its last latency, e.g. "nasdaq 789ms · bargo —ms". */
export function inlineFeedList(providers: ProviderStatus[] | undefined): string {
  return (providers ?? [])
    .filter(providerHealthy)
    .map((p) => `${p.name} ${p.lastLatencyMs ?? "—"}ms`)
    .join(" · ");
}
