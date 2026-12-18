---
status: accepted
---

# An option that expires leaves a manual Portfolio through the ledger

A manual Portfolio's Positions are folded from its ledger (#108), and a Position leaves it only when Transactions or a Spread Close bring it to quantity 0. Nothing in that fold, or in Holdings, knew about expiration. So an option held to its expiration stayed open after the close, in Holdings, in the AI's context and in every later Daily Valuation, until the owner recorded a close by hand. ADR-0020's #107 amendment had already taught valuation to price an option past its expiration at its intrinsic value, but it was still a Position. The owner reported it the evening their ADBE 270/280 call spread expired worthless (2026-12-18): the two other spreads expiring that day had been closed by hand and were gone, and ADBE was still listed as open.

## Decision

**At the close of its expiration day, an option still open in a manual Portfolio is settled through the ledger: written at once when it expired worthless, proposed for the owner to confirm when it expired in the money.** This is **Option Expiry** (`server/src/optionExpiry.ts`).

- **When.** An option is settled by its expiration day's close by the market calendar (ADR-0012: 16:00 ET, 13:00 on an early close), or the last trading day before an expiration that isn't one. The Daily Valuation job does it each trading day after it brings daily Price Bars up to date and before it values Portfolios, so the expiration day's Daily Valuation already leaves out what expired worthless. At start-up, options whose expiration day passed while the server was down are settled before missed days are backfilled.
- **The outcome comes from the underlying's daily close on that day.** A call's intrinsic value is max(0, close − strike), a put's max(0, strike − close). With no close yet, nothing is written: the job's retries or its next run settle it. An outcome is never made up.
- **Worthless: written at once, undoable.** Like a Recorded Fill (ADR-0023), it is a `pending_actions` row with status `applied`, in the Audit Log, and listed with UNDO in the Pending Actions panel. A hand-entered Credit Spread gets a Spread Close (ADR-0022) at net debit 0 for its open contracts, keeping its whole net credit as realized gain; a lone option a closing Transaction at price 0, SELL to close a long one and BUY a short one. Both are dated at the close instant, and written with `source = 'ai'` through the same ledger writes as a Recorded Fill, so undo works the same.
- **In the money: proposed, not written.** A Credit Spread gets a CLOSE_SPREAD Pending Action at the net debit its Legs' intrinsic values imply, capped at the strikes' width; a lone option an ADD Pending Action closing it at its intrinsic value. Whether it was assigned, exercised or closed at another price is the Broker's to say, so the owner confirms, or edits, what happened.
- **Once.** An expiry already written or proposed for the same spread or contract, whatever became of it (applied, undone, pending, confirmed or rejected), is never written or proposed again, so undoing one or rejecting a proposal sticks.
- **Manual Portfolios only.** A Linked Portfolio's Positions are what its Broker reports (ADR-0011), and the Broker removes an expired option itself. A Credit Spread made of a Broker order's Legs in an unlinked Portfolio can't take a Spread Close, so its Legs are settled as lone options are.

## Considered options

- **B. Close it in the Positions fold, with no ledger write.** The fold would treat an option past its expiration as closed at its intrinsic value. Rejected: the fold would need prices, an in-the-money outcome would be a guess at what the Broker did, the realized gain would exist only in the fold and never in the ledger or the Audit Log, and the owner could not correct it.
- **C. Hide it from Holdings after the close.** Cheapest. Rejected: Holdings would disagree with the Positions endpoint, the Daily Valuation and the AI's context, and the realized gain would never be recorded.

## Consequences

- An option expiring worthless leaves Holdings by itself the evening it expires, with its realized gain or loss in the ledger, and the Daily Valuation, history and Holdings agree.
- The ledger now gains rows nobody entered or showed in a screenshot. The guard is ADR-0023's: each is visible in the Pending Actions panel and the Audit Log, and one click to undo.
- An in-the-money expiry still needs the owner, as a Pending Action, so it is held until they answer it. From the next day the Daily Valuation values it at its intrinsic value (ADR-0020, #107).
- A Spread Close or Transaction written for a day already stored reaches that day's Daily Valuation through ADR-0020's re-valuing, as any later ledger change does.
