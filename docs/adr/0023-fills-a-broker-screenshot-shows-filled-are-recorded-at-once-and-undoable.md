---
status: accepted
---

# Fills a broker screenshot shows already filled are recorded at once, and can be undone

ADR-0002 gates every AI ledger write behind a Pending Action: the AI proposes, the owner confirms. That is right when the AI is acting on a request ("add a trade") or reading something it could misread into a trade nobody made. It is wrong for the commonest way an owner updates a manual Portfolio: handing the AI a screenshot of their brokerage's orders list. Those trades are already done. The broker filled them, and the screenshot says so ("Filled, 10 @ 5.03"). Making the owner confirm each one again, in a second place, is busywork. Until they did, the Portfolio widget kept showing positions they had already closed, which is the bug the owner reported.

## Decision

**A Recorded Fill is written to the ledger at once, with nothing to confirm**: a fill that a screenshot in the conversation shows the owner's broker has already filled. The AI records one with `record_broker_fills`, as a Transaction or a Spread Close (ADR-0022).

- **Only from a screenshot.** The tool refuses unless the conversation carries an image; the chat route tells it so. Everything else the AI changes in the ledger, from a typed request or from anything else, is still a Pending Action (ADR-0002).
- **Still a pending_actions row**, with status `applied`, not `pending`, so it is in the Audit Log like any AI write, keeps its payload, and ties to the row it wrote (`pending_action_id`).
- **Undoable.** The Pending Actions panel lists a week of Recorded Fills under RECORDED BY AI, each with UNDO (`POST .../pending-actions/:paId/undo`), which deletes the row it wrote and marks it `undone`. Undo stays possible after the week through the API; the panel just stops listing it.
- **Idempotent.** The same screenshot sent twice records nothing twice. A fill matching one already in the ledger (same instrument, side, quantity and price, and a time within a minute) is skipped, and a Spread Close for more contracts than are open is refused. The tool reports what it recorded and what it skipped, and why.
- **Manual Portfolios only.** A Linked Portfolio's fills come from its Broker (ADR-0011).
- After every chat turn the web app refreshes Positions, Transactions and values, since a turn may have changed them.

## Consequences

- A misread screenshot can now change the ledger without review. The guard is that the change is visible and one click to undo, and the tool is told to skip any row that isn't filled. The owner chose that trade-off.
- A filled order that *opens* a vertical still can't be recorded at its one net credit: a Credit Spread opens with a price per Leg (ADR-0022's open question).
