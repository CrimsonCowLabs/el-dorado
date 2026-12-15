---
status: accepted
---

# A Portfolio has an Account Type, and a manual Portfolio has a Cash Balance

A Portfolio is a name and its Transactions. Owners keep several, often one per real-world account: a taxable brokerage, a Traditional IRA, a Roth IRA, a 401(k). Nothing records which is which, so El Dorado can't group them, total "retirement" money, or let the AI answer "how much of my Roth is in tech?". And a manual Portfolio has no cash at all: its value is its Positions' market value, so a manual IRA holding $12,000 of uninvested cash looks $12,000 smaller than it is. A Linked Portfolio already has cash, in the balances its Broker reports (ADR-0011).

## Decision

### Account Type

**Every Portfolio has an Account Type**, one of:

`taxable` (Taxable brokerage) · `traditional_ira` (Traditional IRA) · `roth_ira` (Roth IRA) · `401k` (401(k)) · `roth_401k` (Roth 401(k)) · `hsa` (HSA) · `529` (529 plan) · `other` (Other)

The types group into **Taxable** (`taxable`), **Retirement** (`traditional_ira`, `roth_ira`, `401k`, `roth_401k`), and **Other** (`hsa`, `529`, `other`) for totals.

- **It is a Portfolio, not a new entity.** "Account" already names the Owner Account (now the User, ADR-0021), a Broker's accounts and the License Key's customer account; a fourth meaning would make every sentence ambiguous. The UI may say "accounts" on the Accounts page, where it plainly means Portfolios.
- **A new Portfolio is `taxable` unless chosen otherwise**, and every existing Portfolio becomes `taxable` on upgrade. The owner changes it whenever they like, a Linked Portfolio included.
- **A Linked Portfolio gets its type from its Broker when it can.** The Plugin API's broker account gains an optional `accountType`, from the list above; a Broker that knows sets it. When it doesn't, the link picker pre-selects a guess from the account's label ("Roth IRA" → `roth_ira`, "IRA" → `traditional_ira`, "401k" → `401k`, "HSA" → `hsa`, else `taxable`), which the owner confirms or changes. An optional addition, so it is a minor Plugin API version.

### Cash Balance

**A manual Portfolio has a Cash Balance**: one amount in dollars and when it was last set.

- **It is set by hand** on the Accounts page, **or proposed by the AI**, for instance from a statement screenshot read by the Vision Model. An AI-proposed Cash Balance is a Pending Action like a proposed Transaction (ADR-0002): nothing changes until the owner confirms it. Pending Actions gain a `SET_CASH` operation for it.
- **Buying and selling don't move it.** It is a figure the owner keeps current, not a ledger. Cash Transactions (deposits, withdrawals, dividends, fees) that buys and sells settle against would change how Positions are folded and the Transaction constraints; they are left for a later ADR.
- **A Linked Portfolio has no Cash Balance of its own**: its cash is what its Broker reports. Unlinking it leaves it with the last reported cash as its Cash Balance.
- Negative values are allowed (a margin debit).

### Balance

**A Portfolio's value is its Positions' market value plus its cash** (the Cash Balance, or the Broker's reported cash). **The user's balance is the sum over all their Portfolios.** The Accounts page shows the balance, then the subtotal per Account Type group, then each Portfolio with its type, value, cash and when its cash was last set or synced.

## Considered options

- **A new Account entity that owns Portfolios.** Rejected: one real account is one Portfolio already (one Linked Portfolio per Broker account, ADR-0011), and a layer above it would hold nothing but a type.
- **Cash only from Brokers.** Rejected: a manual Portfolio's balance would be wrong by its cash, which for retirement accounts is often a large share.
- **Cash Transactions now.** Deferred: they are the right ledger but a larger change, and a hand-kept figure already makes the balance right.
- **Guess the type from the label only.** Rejected: labels are free text and some Brokers know the type exactly.

## Consequences

- `portfolios` gains `account_type` (default `taxable`) and, for manual Portfolios, `cash_balance` and `cash_updated_at`. `pending_actions.operation` gains `SET_CASH`.
- The Plugin API's broker account gains an optional `accountType`.
- CONTEXT.md gains **Account Type** and **Cash Balance**.
