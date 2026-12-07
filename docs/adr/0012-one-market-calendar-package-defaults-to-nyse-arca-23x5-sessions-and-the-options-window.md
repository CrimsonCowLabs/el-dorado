---
status: accepted
---

# One market calendar package, defaulting to NYSE Arca's 23/5 sessions and the options window

US equities now trade 23 hours a day. NYSE Arca, Nasdaq and Cboe EDGX each scheduled an overnight session from Sunday, December 6, 2026 (NYSE Regulation memo RM-26-08; Nasdaq Trader Data News #2026-8; Cboe notice C2026102701). OpenTerminal only knows a 09:30–16:00 ET weekday "open". Before this decision it knew it in two places that disagreed: `web/lib/marketHours.ts` had an open and a close, the server's `marketLikelyOpenedToday` had only the open, and the scheduler hard-coded its own 16:00. Neither knew about holidays or early closes.

## Decision

**One package is the only source of truth for market time: `packages/market-calendar`.** It is an internal workspace package of pure functions with no dependencies, imported by `server/` and `web/`. Every "is the market open", "what session is it" and "minutes since midnight ET" question goes through it. Nothing else hard-codes a session boundary (570, 960 and the like). A test enforces that.

**The equity default is NYSE Arca's 23/5 schedule**, in Arca's own session names (ET):

- `overnight` runs 21:00–04:00.
- `early` runs 04:00–09:30.
- `core` runs 09:30–16:00.
- `late` runs 16:00–20:00.
- `closed` covers the 20:00–21:00 pause, the weekend (Friday 20:00 to Sunday 21:00) and holidays.

Arca, not the NYSE floor, is the NYSE Group venue that trades 23 hours. Nasdaq and EDGX use the same overnight window.

**Options are a separate open/closed flag:** 09:30–16:00, or 09:30–13:00 on an early-close day. Equity and ETF options have no overnight session. The 16:15 close of some ETF and index classes, the extended sessions of about 29 names, and index options' Global Trading Hours are left out, because no exchange publishes a list of classes to key them on.

**Holidays and early closes are a static table copied from NYSE's published calendar** (nyse.com/markets/hours-calendars), 2026–2028 to start. It includes Arca's rule that there is no overnight session on the evening before a holiday, and that overnight trading resumes at 21:00 on the holiday itself. A test fails when the table no longer covers next year, which is the reminder to add a new year.

**Whatever needs regular hours asks for `core`.** That covers the scheduler, `marketLikelyOpenedToday`, daily Price Bars and the chart's freshness label. Their behaviour stays the same apart from the calendar being right: no sweeps on holidays, and on early-close days the after-close run follows 13:00.

**The chart's freshness label stays on `core` until extended-hours data exists.** Price Bars and quotes are regular-hours only today (Yahoo with `includePrePost=false`, tastytrade Candles with `tho=true`). A chart that followed the 23-hour status would show STALE all night. So the top bar can read OVERNIGHT while the chart reads CLOSED, on purpose.

## Considered options

- **Put the calendar in `@openterminal/plugin-api`.** Rejected for now: it would become part of the Plugin contract with its versioning promises before any Plugin needs it.
- **Server-only, with the web asking over HTTP.** Rejected: it's a pure function of the clock, and a round trip adds a failure mode to the top bar for nothing.
- **Each Broker or Market Data Source declares its own hours.** Deferred: brokers' extended windows differ (tastytrade's pre-market starts at 07:00), but that belongs with extended-hours orders, not with the status display.
- **Nasdaq's 23/5 terms (a Day session from 04:00 to 20:00 plus a Night session).** Rejected: the user chose NYSE times. Nasdaq's windows are the same anyway; only the names differ.

## Consequences

- The first slice is #208. The top bar and the chart's label can disagree by design until extended-hours Price Bars land (#209). That work also has to split bars into sessions without the 4-hour gap rule in `server/src/priceHistory.ts`, which a 1-hour pause defeats, and has to date an overnight bar to the next trading day, as the exchanges date overnight trades.
- Extended-hours and overnight time-in-force on orders (tastytrade's `Ext`, `Ext Overnight`, `GTC Ext`, `GTC Ext Overnight`) is separate work on the Broker contract (ADR-0011, #210). Per-symbol options windows are #211.
- Arca's overnight session depends on the SIPs running overnight. The SEC's backstop date, if the SIPs miss December 6, is reported as January 24, 2027. If the launch slips, the calendar's start date moves with it.
