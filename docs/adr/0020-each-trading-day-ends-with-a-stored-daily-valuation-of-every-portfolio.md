---
status: accepted
---

# Each trading day ends with a stored Daily Valuation of every Portfolio

El Dorado shows what a Portfolio is worth now and nothing about what it was worth before. Positions are folded from Transactions on every read, a Linked Portfolio is whatever its Broker reports at the moment (ADR-0011), and a Cash Balance (ADR-0019) is one number with no past. The owner wants to track their Portfolios and the stocks in them over time.

Some of that history could be recomputed: a manual Portfolio's past stock Positions follow from its Transactions, and daily Price Bars (ADR-0009) give their closes. But a Linked Portfolio's past exists only at its Broker, a Cash Balance's past exists nowhere, and no daily option prices are stored. Only a record made at the time covers every Portfolio the same way.

## Decision

**After every trading day's close, the server stores a Daily Valuation of every Portfolio.**

### What is stored

For each Portfolio and trading day, one row: the date, its total value, its cash, and whether the row was **live** (taken at the close) or **backfilled** (recomputed later). With it, one row per Position held: the instrument, quantity, closing price, value, and a **stale** flag when the price wasn't from that day. They live in `terminal.db`, as user data (ADR-0009), and are kept forever; deleting a Portfolio deletes its Daily Valuations. A Daily Valuation records what was true that day: editing an older Transaction later doesn't rewrite it (Rebuild history, below, does on request). (Amended: a Transaction or Spread Close added, changed or deleted later with an `executed_at` on or before a stored day does reach it. A Spread Close entered after the job ran and dated days earlier left that day counting a closed spread, so the chart disagreed with the ledger for good. Triggers on `transactions` and `spread_closes` queue each change, and before history is read every stored day from the earliest changed one on is folded again from the ledger and re-valued in place at that day's own stored prices, keeping its kind and cash; a day left holding a stock it has no price for is deleted rather than kept wrong.)

### When and how

- **The job runs on trading days at 16:30 ET**, or 30 minutes after an early close, by the market calendar (ADR-0012), on the existing server scheduler. It runs once per trading day; a restart after it ran doesn't run it again.
- **First it brings daily Price Bars up to date** for every symbol held in any Portfolio or on any Workspace's watchlist, in the shared Price Bar store. Daily stock history is then the Price Bar store's, which charts read too; there is no second copy of stock prices.
- **Then each Portfolio is valued**: a Linked Portfolio is synced from its Broker first and valued from what it reports; a manual Portfolio from its Positions and Cash Balance. A stock is valued at that day's daily close. **An option is valued at its mid** (halfway between bid and ask) at the time of the job; with no quote, at the last known mark, flagged stale. A Credit Spread is valued as its two Legs. (Amended with #107: an option already past its expiration is valued at its intrinsic value from its underlying's daily close that day, a call at max(0, close − strike) and a put at max(0, strike − close), not stale, ahead of any quote or mark, and so is each Leg of an expired Credit Spread; with no close for the underlying it is priced as an unexpired one is. This holds for the job, backfill and re-valuing alike.) (Amended with ADR-0025: before valuing, the job first settles the options of manual Portfolios that expired that day, writing a worthless one's close to the ledger and proposing an in-the-money one's, so an option that expired worthless isn't valued as still held on its expiration day; options that expired while the server was down are settled at start-up, before missed days are backfilled.)
- A Portfolio that can't be valued (its Broker unreachable, no price for a holding) is retried a few times during the evening and is otherwise left without a row for that day, never given a made-up one. (Amended with #102: a mutual fund's NAV posts after the close, sometimes after every try. So on the last try, a US mutual fund still without a close is valued at its price in the Portfolio's last Daily Valuation, flagged stale, as an option already is, rather than leave the Portfolio out. With no earlier price it is still left out. Since #103, the fund's latest price from a Positions Import (ADR-0024), stale, goes ahead of it. Since a follow-up to #102, mutual funds only: a stock or ETF without a close by the last try still leaves its Portfolio out that day, since a missing close for one means a data problem, not a late NAV. Whether a holding is a fund is asked of Nasdaq's symbol lookup when nothing in memory knows its asset class yet (after a restart, or when another quote source answered first); when that can't be told, the holding is not taken for a fund and its Portfolio is left out.)

### Missed days and earlier history

- **Missed days are filled at start-up for manual Portfolios.** When the server was down at the close, it recomputes each missed trading day from Transactions and daily Price Bars and stores it as backfilled. A backfilled day's cash is the current Cash Balance, flagged approximate, and options without a stored price are left out and flagged. A Linked Portfolio can't be backfilled: its history has a gap, and charts draw the line straight across it.
- **Rebuild history** is a one-time action per manual Portfolio, on the Accounts page, that backfills every trading day from its first Transaction, with the same rules. It replaces earlier backfilled rows and never a live one.

### Where it shows

- **The Accounts page** charts value over time for the balance, each Account Type group and each Portfolio, over 1M · 3M · YTD · 1Y · All, with the change in dollars and percent over the range, and a sparkline on each Portfolio's row. Backfilled stretches are drawn so they read as approximate. (Amended: each series ends at today's live value, the one the selector tiles show, read out as live, so the chart's readout is the balance above it rather than the last close. Since #110 the server adds that live point as it reads history, from the same Positions and prices as `GET /api/portfolios/values`, and works out each series' change over the range, so the chart and the AI's `get_valuation_history` agree on today's value and on the change.)
- **The AI** gets a read-only tool for a user's valuation history, so "how did my Roth do this year?" has an answer. It writes nothing.
- A single Position's history chart is later work; the rows for it are stored from the first day.

## Considered options

- **Recompute history on demand.** Rejected for the reasons above: it can't cover Linked Portfolios, cash or options.
- **Value Portfolios only, without Position rows.** Rejected: the Position rows are what a later Position chart and the AI's "what drove the change?" need, and they cost little.
- **Never backfill.** Rejected: a server that is off one evening would leave holes in every manual Portfolio that the data could fill.
- **Store options' own daily bars.** Deferred: the job's mid is enough to value them, and an options price history is its own feature.

## Consequences

- New tables in `terminal.db` for Daily Valuations and their Position rows, a scheduled job, an API to read history, and an AI tool.
- Daily Price Bars are fetched for held and watched symbols every trading day, which is a little more market-data traffic.
- CONTEXT.md gains **Daily Valuation**.
