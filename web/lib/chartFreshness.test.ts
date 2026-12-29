import { describe, expect, it } from "vitest";
import type { EquitySession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { chartFreshnessState } from "./chartFreshness";

const NOW = 1_700_000_000_000;
// What a chart shows with EXT off: regular-hours bars only.
const CORE_ONLY: ReadonlySet<EquitySession> = new Set(["core"]);
// EXT on with a source that serves early and late bars (Yahoo, eodgooch/OpenTerminal#215).
const EXT_ON: ReadonlySet<EquitySession> = new Set(["core", "early", "late"]);

describe("chartFreshnessState", () => {
  it("returns null off the intraday ranges, regardless of market/quote state", () => {
    expect(
      chartFreshnessState({
        range: "1M",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW,
        now: NOW,
      })
    ).toBeNull();
    expect(
      chartFreshnessState({
        range: "6M",
        equitySession: "closed",
        shownSessions: CORE_ONLY,
        quoteHasError: true,
        lastQuoteUpdatedAt: null,
        now: NOW,
      })
    ).toBeNull();
  });

  it("is shown for 4h on 1M (#159), which ticks live", () => {
    expect(
      chartFreshnessState({
        range: "1M",
        interval: "4h",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 500,
        now: NOW,
      })
    ).toBe("live");
  });

  it("is 'live' on 5D too (also an intraday range), same as 1D", () => {
    expect(
      chartFreshnessState({
        range: "5D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 500,
        now: NOW,
      })
    ).toBe("live");
  });

  it("is 'closed' when the market is closed, even if the quote is healthy", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "closed",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW,
        now: NOW,
      })
    ).toBe("closed");
  });

  // With EXT off the chart shows regular-hours bars only, so it reads CLOSED in every
  // session but core even while the top bar shows the equity market trading (ADR-0012).
  it.each(["overnight", "early", "late"] as const)(
    "is 'closed' in the %s session with EXT off, even with a healthy quote",
    (equitySession) => {
      expect(
        chartFreshnessState({
          range: "1D",
          equitySession,
          shownSessions: CORE_ONLY,
          quoteHasError: false,
          lastQuoteUpdatedAt: NOW,
          now: NOW,
        })
      ).toBe("closed");
    }
  );

  it("is 'closed' (not 'stale') when the market is closed and the quote is also erroring", () => {
    // Off-hours a quote error is unsurprising — "closed" takes priority.
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "closed",
        shownSessions: CORE_ONLY,
        quoteHasError: true,
        lastQuoteUpdatedAt: null,
        now: NOW,
      })
    ).toBe("closed");
  });

  it("is 'live' when the market is open and the quote is fresh and error-free", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 500,
        now: NOW,
      })
    ).toBe("live");
  });

  it("is 'stale' when the market is open but the quote is erroring", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: true,
        lastQuoteUpdatedAt: NOW - 500,
        now: NOW,
      })
    ).toBe("stale");
  });

  it("is 'stale' when the market is open but the quote hasn't ticked in over the stale threshold", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 6_000,
        now: NOW,
      })
    ).toBe("stale");
  });

  it("is 'stale' when the market is open but there has never been a successful quote update", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: null,
        now: NOW,
      })
    ).toBe("stale");
  });

  it("is 'live' right at the stale threshold boundary, 'stale' just past it", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 5_000,
        now: NOW,
        staleAfterMs: 5_000,
      })
    ).toBe("live");
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 5_001,
        now: NOW,
        staleAfterMs: 5_000,
      })
    ).toBe("stale");
  });

  it("respects a custom staleAfterMs", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 2_000,
        now: NOW,
        staleAfterMs: 1_000,
      })
    ).toBe("stale");
  });

  it("is 'stale' when the market is open, the quote feed is healthy, but the history fetch is erroring (e.g. the intraday provider failed over to a cached/fallback series)", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 500,
        historyHasError: true,
        now: NOW,
      })
    ).toBe("stale");
  });

  it("is 'closed' (not 'stale') when the market is closed even if the history fetch is also erroring", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "closed",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW,
        historyHasError: true,
        now: NOW,
      })
    ).toBe("closed");
  });

  it("defaults historyHasError to false when omitted, preserving prior behavior", () => {
    expect(
      chartFreshnessState({
        range: "1D",
        equitySession: "core",
        shownSessions: CORE_ONLY,
        quoteHasError: false,
        lastQuoteUpdatedAt: NOW - 500,
        now: NOW,
      })
    ).toBe("live");
  });

  // eodgooch/OpenTerminal#216: the label follows the sessions the chart shows. Every Market Session, with EXT off and on.
  describe("follows the shown sessions", () => {
    const healthy = { range: "1D", quoteHasError: false, lastQuoteUpdatedAt: NOW - 500, now: NOW };
    const expected: Record<"off" | "on", Record<EquitySession, "live" | "closed">> = {
      off: { overnight: "closed", early: "closed", core: "live", late: "closed", closed: "closed" },
      on: { overnight: "closed", early: "live", core: "live", late: "live", closed: "closed" },
    };

    for (const [ext, shownSessions] of [["off", CORE_ONLY], ["on", EXT_ON]] as const) {
      it.each(["overnight", "early", "core", "late", "closed"] as const)(
        `EXT ${ext}: a healthy quote in the %s session`,
        (equitySession) => {
          expect(chartFreshnessState({ ...healthy, equitySession, shownSessions })).toBe(expected[ext][equitySession]);
        }
      );
    }

    it.each(["early", "late"] as const)("is 'stale' in a shown %s session when the quote stops updating", (equitySession) => {
      expect(
        chartFreshnessState({ ...healthy, equitySession, shownSessions: EXT_ON, lastQuoteUpdatedAt: NOW - 6_000 })
      ).toBe("stale");
      expect(
        chartFreshnessState({ ...healthy, equitySession, shownSessions: EXT_ON, historyHasError: true })
      ).toBe("stale");
    });

    it("is 'closed' in early with EXT on when the source served no early bars", () => {
      expect(
        chartFreshnessState({ ...healthy, equitySession: "early", shownSessions: new Set<EquitySession>(["core", "late"]) })
      ).toBe("closed");
    });

    it("is 'live' overnight only once the chart shows overnight bars", () => {
      const withOvernight = new Set<EquitySession>(["core", "early", "late", "overnight"]);
      expect(chartFreshnessState({ ...healthy, equitySession: "overnight", shownSessions: withOvernight })).toBe("live");
    });
  });
});
