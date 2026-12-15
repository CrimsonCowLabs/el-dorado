import { describe, expect, it } from "vitest";
import { feedHealth, inlineFeedList, providerFailing } from "./feedHealth";
import type { ProviderStatus } from "./status";

const EARLIER = "2026-12-15T15:00:00.000Z";
const LATER = "2026-12-15T15:05:00.000Z";

function provider(name: string, ok: number, failed: number, extra: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    name,
    ok,
    failed,
    lastLatencyMs: null,
    lastSuccess: ok > 0 ? EARLIER : null,
    lastFailure: failed > 0 ? EARLIER : null,
    ...extra,
  };
}

describe("providerFailing", () => {
  it("is failing when its last call failed", () => {
    expect(providerFailing(provider("nasdaq", 5, 1, { lastSuccess: EARLIER, lastFailure: LATER }))).toBe(true);
    expect(providerFailing(provider("bargo", 0, 3))).toBe(true);
  });

  it("isn't failing when it answered after its last failure, or never failed", () => {
    expect(providerFailing(provider("nasdaq", 5, 1, { lastSuccess: LATER, lastFailure: EARLIER }))).toBe(false);
    expect(providerFailing(provider("nasdaq", 5, 0))).toBe(false);
  });

  it("falls back to 'never answered' against an API without lastFailure", () => {
    expect(providerFailing({ name: "a", ok: 0, failed: 2, lastLatencyMs: null })).toBe(true);
    expect(providerFailing({ name: "a", ok: 1, failed: 2, lastLatencyMs: 10, lastSuccess: EARLIER })).toBe(false);
  });
});

describe("feedHealth", () => {
  it("is connecting, and dim, before /api/status answers or any provider has been called", () => {
    expect(feedHealth(undefined)).toMatchObject({ state: "connecting", className: "dim", label: "Feeds: connecting…" });
    expect(feedHealth([])).toMatchObject({ state: "connecting", className: "dim" });
  });

  it("is connecting while every provider is still on its first call", () => {
    expect(feedHealth([provider("nasdaq", 0, 0)]).state).toBe("connecting");
  });

  it("is green when no provider is failing", () => {
    expect(feedHealth([provider("nasdaq", 3, 0), provider("bargo", 1, 0)])).toEqual({
      state: "healthy",
      healthy: 2,
      total: 2,
      className: "up",
      label: "Feeds: 2 of 2 healthy",
    });
  });

  it("is amber when any provider is failing", () => {
    expect(feedHealth([provider("nasdaq", 3, 0), provider("house-clerk", 2, 0), provider("bargo", 0, 4)])).toEqual({
      state: "degraded",
      healthy: 2,
      total: 3,
      className: "amber",
      label: "Feeds: 2 of 3 healthy",
    });
    expect(feedHealth([provider("bargo", 0, 1)])).toMatchObject({ state: "degraded", label: "Feeds: 0 of 1 healthy" });
  });
});

describe("inlineFeedList", () => {
  it("lists the healthy providers and their last latency", () => {
    expect(
      inlineFeedList([
        provider("nasdaq", 1, 0, { lastLatencyMs: 789 }),
        provider("house-clerk", 1, 0, { lastLatencyMs: 9644 }),
        provider("bargo", 0, 2),
        provider("x", 1, 0),
      ])
    ).toBe("nasdaq 789ms · house-clerk 9644ms · x —ms");
    expect(inlineFeedList(undefined)).toBe("");
  });
});
