import { describe, expect, it, vi } from "vitest";
import type { OptionsLevelsSnapshot } from "../optionsLevels/history.js";
import { BUY_COLOR, CALL_OPEN_INTEREST_COLOR, GAMMA_FLIP_COLOR, MAX_PAIN_COLOR, optionsLevels, optionsLevelsValues, PUT_OPEN_INTEREST_COLOR, registerCoreChartOverlays, SELL_COLOR, newYorkDay, type CoreOverlaySources, type OptionChain } from "./builtins.js";
import { createChartOverlayRegistry, overlayEvents, overlayLevels } from "./registry.js";

// #164: the core's Chart Overlays, from data the Free Core already fetches, given here as fakes.

const sources = (over: Partial<CoreOverlaySources> = {}): CoreOverlaySources => ({
  earningsReports: async () => [],
  nextEarnings: async () => null,
  insiderTrades: async () => [],
  congressTrades: async () => [],
  optionChain: async () => ({ underlyingPrice: null, expirationDates: [], selectedDate: null, calls: [], puts: [], source: "nasdaq", delayed: true }),
  riskFreeRate: async () => 0.04,
  optionsLevelsHistory: async () => [],
  ...over,
});

function core(given: CoreOverlaySources) {
  const registry = createChartOverlayRegistry();
  registerCoreChartOverlays(registry, given);
  const events = (key: string, symbol = "AAPL") => overlayEvents(registry.get(key)!.definition, { symbol });
  return { registry, events };
}

const UTC = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

describe("the core's Chart Overlays", () => {
  it("are earnings, insider trades, Congress trades and Options Levels, in that order", () => {
    const { registry } = core(sources());
    expect(registry.list().map((o) => [o.key, o.definition.label, o.pluginId])).toEqual([
      ["earnings", "E", undefined],
      ["insider", "I", undefined],
      ["congress", "C", undefined],
      ["options-levels", "OL", undefined],
    ]);
  });

  it("answer nothing, and no error, for a symbol with no events", async () => {
    const { events } = core(sources());
    for (const key of ["earnings", "insider", "congress"]) expect(await events(key, "QQQ")).toEqual([]);
  });
});

describe("earnings", () => {
  it("marks each reported quarter at its day, and the next earnings date", async () => {
    const earningsReports = vi.fn(async () => [
      { fiscalQtrEnd: "Sep 2026", dateReported: UTC("2026-10-29"), eps: 1.52, consensusForecast: 1.5, surprisePercent: 1.33 },
      { fiscalQtrEnd: "Jun 2026", dateReported: UTC("2026-07-30"), eps: 1.2, consensusForecast: null, surprisePercent: null },
    ]);
    // TradingView gives the moment: 21:30 UTC on 28 January is still the 28th in New York.
    const nextEarnings = vi.fn(async () => ({ nextEarningsDate: Date.parse("2027-01-28T21:30:00Z") / 1000, epsForecast: 1.6 }));
    const { events } = core(sources({ earningsReports, nextEarnings }));

    expect(await events("earnings")).toEqual([
      { date: "2026-10-29", title: "Earnings for the quarter ending Sep 2026", details: ["EPS 1.52 vs 1.5 forecast", "Surprise +1.3%"] },
      { date: "2026-07-30", title: "Earnings for the quarter ending Jun 2026", details: ["EPS 1.2"] },
      { date: "2027-01-28", title: "Next earnings", details: ["EPS forecast 1.6"] },
    ]);
    expect(earningsReports).toHaveBeenCalledWith("AAPL");
    expect(nextEarnings).toHaveBeenCalledWith("AAPL");
  });

  it("doesn't mark the next date twice when it is a reported quarter's", async () => {
    const { events } = core(
      sources({
        earningsReports: async () => [{ fiscalQtrEnd: "Sep 2026", dateReported: UTC("2026-10-29"), eps: 1, consensusForecast: 1, surprisePercent: 0 }],
        nextEarnings: async () => ({ nextEarningsDate: Date.parse("2026-10-29T20:00:00Z") / 1000, epsForecast: null }),
      })
    );
    expect((await events("earnings")).map((e) => e.date)).toEqual(["2026-10-29"]);
  });

  it("keeps what one source answers when the other fails, and fails only when both do", async () => {
    const down = async () => {
      throw new Error("nasdaq 503");
    };
    const one = core(sources({ earningsReports: down, nextEarnings: async () => ({ nextEarningsDate: UTC("2027-01-28"), epsForecast: null }) }));
    expect((await one.events("earnings")).map((e) => e.title)).toEqual(["Next earnings"]);
    const both = core(sources({ earningsReports: down, nextEarnings: down }));
    await expect(both.events("earnings")).rejects.toThrow("nasdaq 503");
  });
});

describe("insider trades", () => {
  const trade = {
    filingDate: "2026-11-04",
    transactionDate: "2026-11-02",
    ownerName: "Jane Doe",
    ownerTitle: "CFO",
    isDirector: false,
    isOfficer: true,
    isTenPercentOwner: false,
    transactionCode: "S",
    acquiredDisposed: "D" as const,
    shares: 1200,
    pricePerShare: 101.5,
    value: 121_800,
  };

  it("marks each trade at its date, a sale red and a buy green, the rest in the Overlay's colour", async () => {
    const { events } = core(
      sources({
        insiderTrades: async () => [
          trade,
          { ...trade, transactionCode: "P", ownerTitle: null, isOfficer: false, isDirector: true, transactionDate: "2026-10-01" },
          { ...trade, transactionCode: "A", pricePerShare: null, value: null, transactionDate: "2026-09-01" },
        ],
      })
    );
    expect(await events("insider")).toEqual([
      {
        date: "2026-11-02",
        title: "Jane Doe (CFO)",
        details: ["Open market sale", "1,200 shares at $101.50", "Value $121,800.00", "Filed 2026-11-04"],
        color: SELL_COLOR,
      },
      {
        date: "2026-10-01",
        title: "Jane Doe (Director)",
        details: ["Open market buy", "1,200 shares at $101.50", "Value $121,800.00", "Filed 2026-11-04"],
        color: BUY_COLOR,
      },
      { date: "2026-09-01", title: "Jane Doe (CFO)", details: ["Grant or award", "1,200 shares", "Filed 2026-11-04"] },
    ]);
  });

  it("falls back to the filing's date, and skips a trade with neither", async () => {
    const { events } = core(
      sources({ insiderTrades: async () => [{ ...trade, transactionDate: "" }, { ...trade, transactionDate: "", filingDate: "" }] })
    );
    expect((await events("insider")).map((e) => e.date)).toEqual(["2026-11-04"]);
  });
});

describe("Congress trades", () => {
  const trade = {
    chamber: "senate" as const,
    memberName: "Sen. A. Member",
    ownerType: "self" as const,
    transactionType: "buy" as const,
    transactionDate: "2026-08-12",
    disclosureDate: "2026-09-20",
    amountRangeLabel: "$1,001 - $15,000",
    assetDescription: "Apple Inc.",
  };

  it("marks each trade at its date, with its member, amount and disclosure", async () => {
    const congressTrades = vi.fn(async () => [
      trade,
      { ...trade, chamber: "house" as const, ownerType: "spouse" as const, transactionType: "sell" as const, transactionDate: null },
    ]);
    const { events } = core(sources({ congressTrades }));
    expect(await events("congress", "AAPL")).toEqual([
      { date: "2026-08-12", title: "Sen. A. Member (Senate)", details: ["Bought $1,001 - $15,000", "Disclosed 2026-09-20"], color: BUY_COLOR },
      {
        date: "2026-09-20",
        title: "Sen. A. Member (House)",
        details: ["Sold $1,001 - $15,000", "Owner: Spouse", "Disclosed 2026-09-20; the filing gives no trade date"],
        color: SELL_COLOR,
      },
    ]);
    expect(congressTrades).toHaveBeenCalledWith("AAPL");
  });
});

describe("Options Levels (#192)", () => {
  const chain = (over: Partial<OptionChain> = {}): OptionChain => ({
    underlyingPrice: 101,
    expirationDates: ["2027-01-08", "2027-01-15"],
    selectedDate: "2027-01-08",
    calls: [
      { strike: 100, bid: 2.9, ask: 3.1, openInterest: 100, gamma: 0.05 },
      { strike: 105, bid: 1, ask: 1.2, openInterest: 300, gamma: 0.03 },
    ],
    puts: [
      { strike: 100, bid: 1.9, ask: 2.1, openInterest: 400, gamma: 0.05 },
      { strike: 105, bid: 4.8, ask: 5, openInterest: 50, gamma: 0.03 },
    ],
    source: "nasdaq",
    delayed: true,
    ...over,
  });
  const NOW = Date.parse("2027-01-04T15:00:00Z");
  // Each expiry's chain is the same, at the expiry asked for.
  const byExpiry = (over: Partial<OptionChain> = {}) => vi.fn(async (_symbol: string, expiry?: string) => chain({ ...over, selectedDate: expiry ?? "2027-01-08" }));

  it("draws max pain and the gamma levels as lines and the implied move as a band, with the expiry and its source", async () => {
    const optionChain = byExpiry();
    // At 100 the 105 puts pay 50×5 = 250; at 105 the 100 calls pay 100×5 = 500.
    // Gamma exposure over both expiries, each gamma × OI × 100 × 101² × 1% = gamma × OI × 10,201, twice:
    // calls 100 +102,010, 105 +183,618; puts 100 −408,040, 105 −30,603. Net 100 −306,030, 105 +153,015:
    // the flip is at 100 + 5 × 306,030/459,045 = 103.33.
    expect(await optionsLevels(sources({ optionChain }), "AAPL", undefined, NOW)).toEqual({
      source: "nasdaq",
      delayed: true,
      choices: ["2027-01-08", "2027-01-15"],
      choice: "2027-01-08",
      lines: [
        { part: "max-pain", price: 100, title: "Max pain 100", color: "#e040fb" },
        { part: "call-wall", price: 105, title: "Call wall 105 ($184K per 1%)", color: BUY_COLOR },
        { part: "put-wall", price: 100, title: "Put wall 100 (−$408K per 1%)", color: SELL_COLOR },
        { part: "gamma-flip", price: expect.closeTo(103.3333, 4), title: "Zero-gamma flip 103.33", color: "#ffd54f" },
      ],
      bands: [{ part: "implied-move", halfWidth: 5, title: "Implied move ±5.00 (100 straddle)" }],
      histograms: [
        {
          part: "open-interest",
          title: "Open interest 2027-01-08",
          series: [
            { name: "Calls", color: CALL_OPEN_INTEREST_COLOR },
            { name: "Puts", color: PUT_OPEN_INTEREST_COLOR },
          ],
          rows: [
            { price: 100, values: [100, 400] },
            { price: 105, values: [300, 50] },
          ],
        },
      ],
      history: [],
      notes: [],
    });
    expect(optionChain.mock.calls).toEqual([
      ["AAPL", undefined],
      ["AAPL", "2027-01-15"],
    ]);
  });

  it("draws open interest at the 1,000 strikes nearest the underlying price at most", async () => {
    const calls = Array.from({ length: 1200 }, (_, i) => ({ strike: i + 1, openInterest: 1 }));
    const levels = await optionsLevels(sources({ optionChain: byExpiry({ underlyingPrice: 900, calls, puts: [] }) }), "AAPL", undefined, NOW);
    const rows = levels.histograms?.[0].rows ?? [];
    expect(rows).toHaveLength(1000);
    expect([rows[0].price, rows[999].price]).toEqual([201, 1200]);
    expect(levels.notes).toContainEqual({ part: "open-interest", text: "Open interest shows the 1000 strikes nearest the price, of the 1200 the 2027-01-08 chain lists." });
  });

  it("asks for the expiry picked, and for the nearest once it has passed", async () => {
    const optionChain = byExpiry();
    expect((await optionsLevels(sources({ optionChain }), "AAPL", "2027-01-15", NOW)).choice).toBe("2027-01-15");
    expect(optionChain).toHaveBeenNthCalledWith(1, "AAPL", "2027-01-15");
    optionChain.mockClear();
    expect((await optionsLevels(sources({ optionChain }), "AAPL", "2027-01-01", NOW)).choice).toBe("2027-01-08");
    expect(optionChain).toHaveBeenNthCalledWith(1, "AAPL", undefined);
    optionChain.mockClear();
    await optionsLevels(sources({ optionChain }), "AAPL", "next friday", NOW);
    expect(optionChain).toHaveBeenNthCalledWith(1, "AAPL", undefined);
  });

  it("says why a level is left out rather than guess it", async () => {
    const bare = (rows: OptionChain["calls"]) => rows.map((r) => ({ strike: r.strike, openInterest: null, bid: null, ask: r.ask }));
    const c = chain();
    const levels = await optionsLevels(sources({ optionChain: byExpiry({ calls: bare(c.calls), puts: bare(c.puts) }) }), "AAPL", undefined, NOW);
    expect(levels.lines).toEqual([]);
    expect(levels.bands).toEqual([]);
    expect(levels.histograms).toEqual([]);
    expect(levels.notes).toEqual([
      { part: "max-pain", text: "Max pain unavailable: the 2027-01-08 chain has no open interest." },
      { part: "open-interest", text: "Open interest unavailable: the 2027-01-08 chain gives none." },
      { part: "implied-move", text: "Implied move unavailable: no 2027-01-08 strike has a bid and an ask on both its call and its put." },
      {
        part: ["call-wall", "put-wall", "gamma-flip"],
        text: "Gamma exposure unavailable: the chains within 45 days have no gamma, implied volatility or price to work one out from.",
      },
    ]);
  });

  it("says how many contracts' open interest max pain, the histogram and gamma exposure didn't know", async () => {
    const c = chain();
    const some = byExpiry({ calls: [{ ...c.calls[0], openInterest: null }, c.calls[1]] });
    const levels = await optionsLevels(sources({ optionChain: some }), "AAPL", undefined, NOW);
    // The 100 call's open interest isn't known: no bar for it, never a guess.
    expect(levels.histograms?.[0].rows).toEqual([
      { price: 100, values: [null, 400] },
      { price: 105, values: [300, 50] },
    ]);
    expect(levels.notes).toEqual([
      { part: "max-pain", text: "Max pain counts the 1 contract whose open interest isn't known as none open." },
      { part: "open-interest", text: "Open interest isn't known for 1 contract of the 2027-01-08 chain; it has no bar." },
      { part: ["call-wall", "put-wall", "gamma-flip"], text: "Gamma exposure counts 2 contracts whose open interest isn't known as none open." },
    ]);
  });

  it("works gamma out from the implied volatility, or the price, when the chain serves none", async () => {
    const c = chain();
    const noGamma = (rows: OptionChain["calls"], iv: number | null) => rows.map(({ gamma: _gamma, ...r }) => ({ ...r, impliedVolatility: iv }));
    for (const iv of [0.3, null]) {
      const levels = await optionsLevels(sources({ optionChain: byExpiry({ calls: noGamma(c.calls, iv), puts: noGamma(c.puts, iv) }) }), "AAPL", undefined, NOW);
      expect(levels.lines.map((l) => l.part)).toEqual(["max-pain", "call-wall", "put-wall", "gamma-flip"]);
      expect(levels.notes).toEqual([]);
    }
  });

  it("says when the gamma exposure leaves contracts out, and when net exposure never changes sign", async () => {
    const c = chain();
    // The puts have no gamma, volatility or price, so only the calls add any: positive throughout.
    const puts = c.puts.map((r) => ({ strike: r.strike, openInterest: r.openInterest }));
    const levels = await optionsLevels(sources({ optionChain: byExpiry({ puts }) }), "AAPL", undefined, NOW);
    expect(levels.lines.map((l) => l.part)).toEqual(["max-pain", "call-wall"]);
    expect(levels.notes).toEqual([
      { part: "implied-move", text: "Implied move unavailable: no 2027-01-08 strike has a bid and an ask on both its call and its put." },
      { part: ["call-wall", "put-wall", "gamma-flip"], text: "Gamma exposure leaves out 4 contracts with no gamma or volatility to work one out from." },
      { part: "put-wall", text: "Put wall unavailable: no put has gamma exposure." },
      { part: "gamma-flip", text: "Zero-gamma flip unavailable: net gamma exposure is positive at every strike." },
    ]);
  });

  it("sums gamma over the expiries within 45 days only, the nearest 12, and says which it couldn't read", async () => {
    const days = Array.from({ length: 20 }, (_, i) => new Date(Date.parse("2027-01-05T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10));
    const expirationDates = [...days, "2027-02-17", "2027-03-19"];
    const optionChain = vi.fn(async (_symbol: string, expiry?: string) => {
      if (expiry === "2027-01-06") throw new Error("timed out");
      // Yahoo serves its front month whatever is asked for: that is no chain for 2027-01-07.
      if (expiry === "2027-01-07") return chain({ expirationDates, selectedDate: "2027-01-05" });
      return chain({ expirationDates, selectedDate: expiry ?? "2027-01-05", ...(expiry === "2027-01-08" && { source: "yahoo" }) });
    });
    const levels = await optionsLevels(sources({ optionChain }), "AAPL", undefined, NOW);
    const asked = optionChain.mock.calls.map(([, e]) => e);
    expect(asked).toEqual([undefined, ...days.slice(1, 12)]);
    expect(levels.notes).toEqual([
      {
        part: ["call-wall", "put-wall", "gamma-flip"],
        text: "Gamma exposure sums 10 expiries, to 2027-01-16; the nearest 12 of the 21 within 45 days; 2 expiries couldn't be read; some from yahoo.",
      },
    ]);
  });

  it("still draws max pain and the implied move when the gamma exposure fails", async () => {
    const riskFreeRate = async () => {
      throw new Error("no rate");
    };
    const levels = await optionsLevels(sources({ optionChain: byExpiry(), riskFreeRate }), "AAPL", undefined, NOW);
    expect(levels.lines.map((l) => l.part)).toEqual(["max-pain"]);
    expect(levels.bands).toHaveLength(1);
    expect(levels.notes).toEqual([{ part: ["call-wall", "put-wall", "gamma-flip"], text: "Gamma exposure unavailable: no rate" }]);
  });

  it("is delayed when any chain it sums is", async () => {
    const optionChain = vi.fn(async (_symbol: string, expiry?: string) =>
      chain({ selectedDate: expiry ?? "2027-01-08", source: "plugin:tastytrade", delayed: expiry === "2027-01-15" })
    );
    expect((await optionsLevels(sources({ optionChain }), "AAPL", undefined, NOW)).delayed).toBe(true);
    expect((await optionsLevels(sources({ optionChain: byExpiry({ source: "plugin:tastytrade", delayed: false }) }), "AAPL", undefined, NOW)).delayed).toBe(false);
  });

  it("says so for a symbol with no options", async () => {
    const none = chain({ expirationDates: [], selectedDate: null, calls: [], puts: [] });
    const levels = await optionsLevels(sources({ optionChain: async () => none }), "BRK.A", undefined, NOW);
    expect(levels).toMatchObject({ lines: [], bands: [], histograms: [], choices: [], notes: [{ text: "No options are listed for BRK.A." }] });
    expect(levels.choice).toBeUndefined();
  });

  it("says so when no expiry is within 45 days", async () => {
    const far = byExpiry({ expirationDates: ["2027-03-19"] });
    const levels = await optionsLevels(sources({ optionChain: async (symbol, expiry) => far(symbol, expiry ?? "2027-03-19") }), "AAPL", undefined, NOW);
    expect(levels.lines.map((l) => l.part)).toEqual(["max-pain"]);
    expect(levels.notes).toEqual([{ part: ["call-wall", "put-wall", "gamma-flip"], text: "Gamma exposure unavailable: AAPL has no expiry within 45 days." }]);
  });

  describe("past days (#195)", () => {
    const day = (date: string, over: Partial<OptionsLevelsSnapshot> = {}): OptionsLevelsSnapshot => ({
      userId: 1,
      symbol: "AAPL",
      date,
      expiry: date,
      underlyingPrice: 100,
      maxPain: 98,
      impliedMove: 4,
      callWall: 110,
      putWall: 90,
      gammaFlip: 99,
      source: "nasdaq",
      delayed: true,
      ...over,
    });
    const past = [day("2026-12-30"), day("2026-12-31", { maxPain: null, gammaFlip: null, underlyingPrice: 102 })];

    // Each is drawn across the next trading day, the one it was known for: the 31st's across Monday
    // 4 January, past New Year's Day.
    it("draws the User's snapshots before today as step lines, each day a point and a level not worked out a gap", async () => {
      const optionsLevelsHistory = vi.fn(async () => past);
      const levels = await optionsLevels(sources({ optionChain: byExpiry(), optionsLevelsHistory }), "AAPL", undefined, NOW);
      expect(optionsLevelsHistory).toHaveBeenCalledWith("AAPL", "2027-01-04");
      expect(levels.history).toEqual([
        { part: "max-pain", color: MAX_PAIN_COLOR, points: [{ date: "2026-12-31", price: 98 }] },
        { part: "implied-move", points: [{ date: "2026-12-31", price: 104 }, { date: "2027-01-04", price: 106 }] },
        { part: "implied-move", points: [{ date: "2026-12-31", price: 96 }, { date: "2027-01-04", price: 98 }] },
        { part: "call-wall", color: BUY_COLOR, points: [{ date: "2026-12-31", price: 110 }, { date: "2027-01-04", price: 110 }] },
        { part: "put-wall", color: SELL_COLOR, points: [{ date: "2026-12-31", price: 90 }, { date: "2027-01-04", price: 90 }] },
        { part: "gamma-flip", color: GAMMA_FLIP_COLOR, points: [{ date: "2026-12-31", price: 99 }] },
      ]);
    });

    it("draws max pain's and the implied move's only beside the nearest expiry, whose they are", async () => {
      const optionsLevelsHistory = async () => past;
      const later = await optionsLevels(sources({ optionChain: byExpiry(), optionsLevelsHistory }), "AAPL", "2027-01-15", NOW);
      expect(later.history?.map((h) => h.part)).toEqual(["call-wall", "put-wall", "gamma-flip"]);
      const nearest = await optionsLevels(sources({ optionChain: byExpiry(), optionsLevelsHistory }), "AAPL", "2027-01-08", NOW);
      expect(nearest.history?.map((h) => h.part)).toEqual(["max-pain", "implied-move", "implied-move", "call-wall", "put-wall", "gamma-flip"]);
    });

    it("leaves out only the past days when they can't be read", async () => {
      vi.spyOn(console, "warn").mockImplementationOnce(() => {});
      const levels = await optionsLevels(sources({ optionChain: byExpiry(), optionsLevelsHistory: async () => Promise.reject(new Error("locked")) }), "AAPL", undefined, NOW);
      expect(levels.history).toEqual([]);
      expect(levels.lines).toHaveLength(4);
    });

    it("are snapshotted as the nearest expiry's levels, with the underlying price and source", async () => {
      expect(await optionsLevelsValues(sources({ optionChain: byExpiry() }), "AAPL", NOW)).toEqual({
        expiry: "2027-01-08",
        underlyingPrice: 101,
        maxPain: 100,
        impliedMove: 5,
        callWall: 105,
        putWall: 100,
        gammaFlip: expect.closeTo(103.3333, 4),
        source: "nasdaq",
        delayed: true,
      });
      // After the close on an expiry day a source may still serve that day's expiry as its nearest:
      // the snapshot is of the next one.
      const closed = vi.fn(async (_symbol: string, expiry?: string) => chain({ expirationDates: ["2027-01-04", "2027-01-08"], selectedDate: expiry ?? "2027-01-04" }));
      expect((await optionsLevelsValues(sources({ optionChain: closed }), "AAPL", Date.parse("2027-01-04T21:45:00Z")))?.expiry).toBe("2027-01-08");
      expect(closed.mock.calls[0]).toEqual(["AAPL", undefined]);
      expect(closed.mock.calls[1]).toEqual(["AAPL", "2027-01-08"]);
      const none = chain({ expirationDates: [], selectedDate: null, calls: [], puts: [] });
      expect(await optionsLevelsValues(sources({ optionChain: async () => none }), "BRK.A", NOW)).toBeNull();
    });
  });

  it("passes the registry's check", async () => {
    const { registry } = core(sources({ optionChain: byExpiry({ source: "plugin:tastytrade", delayed: false }) }));
    const checked = await overlayLevels(registry.get("options-levels")!.definition, { symbol: "AAPL", choice: "2099-01-08" });
    expect(checked).toMatchObject({ source: "plugin:tastytrade", delayed: false, bands: [{ part: "implied-move" }], histograms: [{ part: "open-interest" }] });
    expect(checked.lines.map((l) => l.part)).toEqual(["max-pain", "call-wall", "put-wall", "gamma-flip"]);
  });
});

describe("newYorkDay", () => {
  it("is the day in New York, which can be the day before UTC's", () => {
    expect(newYorkDay(Date.parse("2026-03-10T03:00:00Z") / 1000)).toBe("2026-03-09");
    expect(newYorkDay(Date.parse("2026-03-10T15:00:00Z") / 1000)).toBe("2026-03-10");
  });
});
