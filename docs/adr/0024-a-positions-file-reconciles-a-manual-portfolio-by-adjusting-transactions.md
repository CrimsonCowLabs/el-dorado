---
status: accepted
---

# A positions file reconciles a manual Portfolio by adjusting Transactions

An owner keeps money at a broker El Dorado has no Broker Plugin for: today, an IRA at Fidelity. The only way that broker reports holdings is a positions file. For Fidelity this is the Portfolio Positions CSV: per account, each holding's quantity, last price and cost basis, plus the money-market cash. It is a snapshot of holdings, not a list of trades. The owner wants that account in El Dorado as a Portfolio of its own, counted in the Accounts page balance, and wants it to match the file after every upload.

A manual Portfolio's Positions are not stored. They are folded from its Transactions (see Position). So "make it match the file" cannot overwrite a quantity. It has to write Transactions.

## Decision

**A Positions Import makes a manual Portfolio's Positions and Cash Balance match a broker's positions file, by writing adjusting Transactions dated the file's date.** The file is the source of truth for the accounts it lists, and for nothing else.

- **Parsed by code, not the AI.** The format is exact and the numbers matter. Each broker's format is one parser behind a small interface; Fidelity's Portfolio Positions CSV is the first. Statement import (a screenshot or pasted text read by the AI, proposing Pending Actions) stays for everything else.
- **Matched by the broker's account number**, stored on the Portfolio. The first time a number appears, the owner picks a manual Portfolio for it or creates one; the Account Type is guessed from the file's account name. Linked Portfolios can't be chosen (their Broker is their source of truth, ADR-0011).
- **Adjusting Transactions, never deletions.** Each Position is brought to the file's quantity and total cost basis:
  - a new holding is a BUY of its quantity at its average cost basis;
  - more shares are a BUY of the difference, priced so the total cost basis matches the file;
  - fewer shares are a SELL of the difference at the file's last price;
  - a holding the file no longer lists is a SELL of all of it at its last known price;
  - the same quantity at a slightly different cost basis writes nothing.

  Rewriting the Portfolio from scratch each time would be simpler. It would also erase its history and its Daily Valuation backfill.
- **Cash rows set the Cash Balance.** These are a money-market or sweep row (Fidelity marks one with `**`).
- **Rows it can't value are skipped, with the reason shown.** These are a holding with no price (a delisted CUSIP) and, for now, an option.
- **Previewed, then applied at once, and undoable in one step.** The owner sees every change and applies them with one action. The AI is not involved, so ADR-0002's gate does not apply. The import is recorded (account number, file date, each parsed row with its last price, and the Transactions and Cash Balance it wrote), and undo reverses all of it. Only an account's latest import can be undone. A file older than the account's latest import is refused, and the same file twice changes nothing.
- **The Portfolio stays a manual Portfolio.** The owner may still edit it by hand. The next import reconciles any drift.

## Consequences

- A sell written to reconcile is not a real trade. Its realized gain or loss is approximate. The file's cost basis is what the Portfolio matches, not its trade history.
- The Portfolio's history starts at its first import. The balance and Account Type group series jump that day, and the Accounts chart marks the day.
- The import's last prices are kept, so a holding with no market price can fall back to its latest imported price (stale) rather than leave the Portfolio out of a Daily Valuation. Mutual funds, the commonest IRA holding, needed their own pricing fix for the same reason. (Amended with #102: that fallback is for mutual funds only; see ADR-0020.)
