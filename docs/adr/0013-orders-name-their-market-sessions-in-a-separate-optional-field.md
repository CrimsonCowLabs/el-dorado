---
status: accepted
---

# Orders name their Market Sessions in a separate optional field, and the core enforces the extended-hours rules

> **Renamed by [ADR-0015](0015-el-dorado-sells-one-time-plugin-licenses-through-a-self-run-rust-licensing-service.md).** This ADR predates the rebrand to El Dorado; its old product, env var, config, package and manifest names are kept as historical text.

US equities trade 23 hours a day on NYSE Arca's schedule (ADR-0012), and brokers let an order work outside `core`: tastytrade's time-in-force has `Ext`, `Ext Overnight`, `GTC Ext` and `GTC Ext Overnight`. The Broker contract (ADR-0011, Plugin API 1.2.0) can't say so. Its "v1 order shape" has only `day` or `gtc`, so every order the core sends is a `core` order, and a working tastytrade `Ext` order reads back as plain `day`. The evidence and the options are in the triage comment on #210; the maintainer accepted its recommendations.

## Decision

**A separate optional `sessions` field, not new time-in-force values (Plugin API 1.4.0, a minor).** `BrokerOrderRequest`, `BrokerOrder` and so `PluginOrderDraft` gain an optional `sessions`: the exact set of Market Sessions the order works in, named as ADR-0012 names them (`overnight`, `early`, `core`, `late`, exported as `BROKER_SESSIONS`). `timeInForce` stays `day | gtc`, so how long an order lasts and when it may trade stay independent, and later durations (IOC, GTD) don't multiply against sessions. `BrokerLimits` gains an optional `sessions`: the sets the Broker accepts, e.g. `[["core"], ["early", "core", "late"], ["overnight", "early", "core", "late"]]`, which must include `["core"]`. Both are purely optional fields, so a Plugin built for an earlier 1.x keeps loading. A set, not a named preset, because "extended" is ambiguous: Arca Rule 1.1's "Extended Hours Trading" includes overnight. `BROKER_SESSIONS` is its own constant rather than `MARKET_DATA_BAR_SESSIONS` (Plugin API 1.3.0), because that one is a Price Bar request's `core` or `all`, not a list of session names.

**Absent means `["core"]`, today's meaning, and the core sends it that way.** `checkOrder` turns a missing `sessions` and `["core"]` into one canonical form, with no `sessions` at all, so the two compare equal against an Order Preview and a Broker built before 1.4.0 gets exactly the order it always got. Any other set is put in `BROKER_SESSIONS` order, so the same set named in another order is the same order. Changing the sessions after a preview is a changed order (`changed_since_preview`).

**A Broker that declares no `limits.sessions` takes `core` orders only.** The core refuses it any order whose sessions go beyond `core` (`outside_limits`). Otherwise a Broker that doesn't know the field would ignore it and place the order `core`-only, which is a different order than the one the user confirmed.

**The extended-hours rules are core rules, in `checkOrder`.** Not only in the order ticket, because Pending Orders and Plugins with a Trade Grant reach the order path without it. Any order whose sessions go beyond `core` must be a `limit` order with a single `EQUITY` Leg (`invalid` otherwise): tastytrade takes no market or stop orders outside `core`, Arca takes no market orders in `overnight` or `early`, and no Broker in sight trades options outside `core`. Its `sessions` must be one of the Broker's declared sets (`outside_limits` otherwise).

**Which symbols may trade outside `core` is the Broker's Order Preview's to say.** Brokers declare only static `limits.sessions`. Per-symbol eligibility (tastytrade allows overnight only for S&P 500 and Nasdaq-100 names and select ETFs) is checked by the Broker's Order Preview, which the core already requires before any order is sent. There is no per-symbol contract method.

**Per-Broker hours stay out of the contract.** Sessions are named by Arca's windows (ADR-0012), but a Broker's own hours inside them can be narrower: tastytrade's `early` session opens at 07:00 ET, not Arca's 04:00. The contract doesn't carry them; the Broker's preview and its own handling of a resting order decide. This closes ADR-0012's deferral ("Each Broker or Market Data Source declares its own hours. Deferred: … that belongs with extended-hours orders"): it is decided against, for now, rather than left open.

**The paper broker is clock-aware.** As the reference Broker and the core's test fixture (ADR-0011), it exercises what a real Broker will do. It uses `@openterminal/market-calendar`, an internal workspace package, which doesn't put the calendar in the Plugin API (ADR-0012's choice stands). It declares all three sets above. A limit order fills at once only if `marketSession(now()).equity` is one of its sessions (`core` when it names none); otherwise it rests `open` and fills on the next `orders`, `positions` or `fills` call made during one of them. Outside `core` it takes only a short fixed list of symbols, and its Order Preview refuses the rest, so the core's preview-rejection path is exercised. Day orders don't expire, as they didn't before.

This amends ADR-0011's "v1 order shape" sentence: an order also carries an optional set of Market Sessions, and each Broker declares the sets it supports.

## Considered options

- **New time-in-force values** (`day_ext`, `gtc_ext`, `day_ext_overnight`, …), mirroring tastytrade. Rejected: they multiply every later duration by every session set, can't express Arca's set-based designation, widen `BrokerOrder.timeInForce` under 1.x Plugins with exhaustive switches, and make a 1.4 Broker fail to load on an older core (`validateLimits` rejects unknown values).
- **Named presets** (`core | extended | all`). Rejected: "extended" collides with Arca's own definition, which includes overnight.
- **A per-symbol `Broker.sessionsFor(accountId, symbol)` method.** Deferred: it adds contract surface for what the Order Preview already answers, and tastytrade publishes no eligibility endpoint.
- **Per-Broker hours in the contract.** Deferred, as above.
- **The order-ticket rules in the UI only.** Rejected: Pending Orders and Plugins with a Trade Grant don't go through the ticket.
- **A paper broker that accepts sessions but fills as before, ignoring the clock.** Rejected: it would never exercise a resting order or a preview refusal, the behaviours real Brokers have.

## Consequences

- No real Broker takes non-core orders yet. tastytrade declares no `limits.sessions` until its `Ext*` values are verified by hand (#221) and mapped (#222); until then its `replaceOrder` keeps refusing working `Ext*` orders (#218) and the core refuses it any non-core order.
- The order ticket offers a session choice, from the Broker's declared sets, only for a single-leg equity limit order at a Broker that declares more than `["core"]`; it shows the current Market Session, and a fixed warning whenever the sessions go beyond `core` (more for `overnight`). The open-orders widget shows an order's sessions and its REPLACE keeps them; Pending Orders shows and edits them (#220). The AI's `propose_order` tool takes `sessions`, and the Audit Log's description of an order names a set beyond `core` (e.g. `BUY 10 AAPL limit 150 day early+core+late`).
- Because the paper broker now follows the clock, a test that expects it to fill a limit order at once must give it a clock in `core`, or the order's sessions.
- The batteries-included build lets a first-party Plugin depend on `@openterminal/market-calendar`, which both images already install.
