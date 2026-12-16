---
status: accepted
---

# A Credit Spread is closed at one net debit, recorded in its own `spread_closes` table

A brokerage fills a Credit Spread's closing order as one complex order at one net price for both Legs, and that one price is all it shows the owner: "closed NVDA 170/165 put spread ×10 at 0.45 debit". It shows no price for either Leg. El Dorado could only close a spread with a closing Transaction per Leg, each with its own price (ADR-0004), so there was no honest way to record what the brokerage reported. The AI assistant, handed a screenshot of a closed spread, asked the owner for the Leg prices, which they didn't have. The spreads stayed open. Worse, the Pending Action confirm route and the Pending Actions panel both dropped a Leg's `spread_id`, so even a closing Leg the AI proposed with prices landed as a stray single option: buying back the short Leg opened a new long put beside the still-open spread.

## Decision

**A Spread Close records closing some or all of a hand-entered Credit Spread's contracts at one net debit per share for both Legs.** It is a row in a new `spread_closes` table, keyed by the spread's `spread_id`: `quantity`, `price` (the net debit per share, not ×100), `executed_at`, `source` (`manual` or `ai`), and the `pending_action_id` that proposed it. It is a User's own data (ADR-0021).

- **Its own table, not a Transaction.** A Transaction is one fill of one instrument (CONTEXT.md), and much of the code assumes it, from the average-cost fold to the Transactions list to the valuation backfill's price lookups. A row for two instruments at once would break every one of them. Splitting the net debit across two Leg Transactions was rejected too: whatever split we chose (all of it on the short Leg, say) would put a made-up price in the ledger, which the owner never paid.
- **Folded with the Transactions, in time order.** A Spread Close takes `quantity` paired contracts off both Legs at once, and realizes (short Leg's average price − long Leg's average price − net debit) × quantity × 100. The Legs' average prices are unchanged, so what's left open keeps its own net credit and max risk. A Spread Close made when no spread was open (closed already, or never opened) changes nothing. The fold stays free of I/O, so a backfilled Daily Valuation (ADR-0020) holds a spread until the day of its close.
- **Only a hand-entered Credit Spread.** A Broker order's spread (`broker-order:`, ADR-0011) is closed by the Broker's own fills.
- **The AI proposes one as a `CLOSE_SPREAD` Pending Action** (ADR-0002), with `propose_close_credit_spread`, naming the spread by the `spreadId` each Credit Spread Position now carries. The owner can change the quantity, net debit and time before confirming. Confirming checks again that that many contracts are still open, since the spread may have been closed meanwhile.

And the two bugs that hid a spread's Legs from it are fixed: confirming an ADD keeps its `spread_id`, and an EDIT sets the one confirmed or keeps the row's own, so editing a Leg's price never unlinks it from its spread.

## Consequences

- ADR-0004 still records how a spread is *opened*: two Leg Transactions sharing a `spread_id`. A spread can still be closed Leg by Leg with Transactions carrying its `spread_id`, when the Leg prices are known.
- The Transactions list doesn't show Spread Closes yet. A closed spread's realized P&L shows on its Credit Spread Position.
- Opening a spread still takes a price per Leg (`POST /:id/credit-spreads`). Opening one at a single net credit would be its own decision.
