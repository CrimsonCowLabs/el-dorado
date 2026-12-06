---
status: accepted
---

# Brokers and Market Data Sources are core Plugin API contracts, and the Broker is the source of truth for a Linked Portfolio

We want a tastytrade Plugin that serves OpenTerminal's market data and trades from the user's account. A later automation Plugin must be able to trade through it, and later through Alpaca, IBKR and others. The Plugin API (ADR-0008) only lets a Plugin register AI tools, a router, Plugin Settings, widgets and Tour steps. Nothing lets a Plugin supply core data or offer a service to another Plugin, and a Portfolio is a hand-kept ledger whose Positions are computed from its Transactions.

## Decision

**Two new registries in the Plugin API (1.2.0, a minor and additive change).** A Plugin can register a **Market Data Source** for quotes, Price Bars and option chains (with greeks), and a **Broker** for accounts, balances, positions, orders and fills. Both contracts are broker-neutral, live in `@openterminal/plugin-api`, and are MIT like the rest of the core. The core's own widgets (order ticket, open orders, Linked Portfolio view) and every other Plugin reach a Broker only through the core's registry, never by importing the Broker's Plugin. So the automation Plugin depends on the contract, not on tastytrade, and adding Alpaca needs no new UI.

**Market Data Sources come before the built-in sources, and the built-ins remain the fallback.** For each data kind it names, an enabled Plugin's source goes at the front of the core's `withFallback` chain, and Yahoo, Nasdaq, Finnhub and the rest stay behind it. When several Plugins serve the same kind, the user sets their order in Settings › Plugins, and the order of the `plugins` config is the default. The contract is request-based: a Plugin that streams (tastytrade's DXLink) keeps the stream inside itself, subscribes only to symbols the core has asked for, and answers from the latest values. That stays within tastytrade's API terms, which forbid subscribing to large slices of the market to collect data. Bulk features (screeners, movers) stay on the built-in sources.

**A Linked Portfolio belongs to its Broker.** Linking one Broker account makes a Linked Portfolio. The Broker's reported Positions and balances are the truth, not the average-cost calculation over Transactions. Its Transactions are imported from the Broker's fills (`source = broker`): the last 365 days when linked, older history on request, live fills from the Broker's stream while the server runs, and a catch-up at startup. They can't be edited by hand. A multi-leg order's fills share a `spread_id` (see the amendment to ADR-0004). While the Broker's Plugin is disabled, the Linked Portfolio is frozen at its last sync with no orders possible. Unlinking turns it into a manual Portfolio that keeps its Transactions. Nothing is deleted automatically.

**Order safety lives in the core, not in each Broker:**

- Every order targets one Linked Portfolio, never a Broker in general, and goes to that portfolio's Broker in its current Order Environment. That Order Environment is `sandbox` by default.
- The core gets an Order Preview before sending any order.
- The core gives every order a Client Order ID. A Broker must treat a repeated ID as the same order.
- The AI assistant can only propose a Pending Order, which a human confirms (the ADR-0002 pattern).
- A Plugin can place, replace or cancel orders only if it declares that it trades and the user grants it a Trade Grant.
- A global Trading Switch blocks every order from every source.
- Every order event gets an Audit Log Entry naming who caused it: the user, a confirmed Pending Order, or a Plugin id.

**The v1 order shape:** 1 to 4 Legs; market, limit, stop or stop-limit; day or GTC; and a net debit or credit for options orders. Each Broker declares what it supports, so the order ticket rejects an order the Broker can't carry before sending it. Linked orders (OCO, OTO, OTOCO), futures and crypto wait for later.

**`plugins/paper-broker` is the reference Broker.** It is a free first-party Plugin that simulates accounts and fills, ships switched off in the batteries-included image, and is the fixture the core's Broker, Linked Portfolio and order work is tested against. It also serves as a permanent paper-trading Broker, so a new Broker Plugin (tastytrade, Alpaca, IBKR) has a working example to follow.

**The tastytrade Plugin itself** is free and MIT, lives in `plugins/tastytrade`, and ships switched off in the batteries-included image. Each user brings their own OAuth client secret and refresh token, stored as `secret` Plugin Settings, one pair per environment. Its market data always reads from production, because tastytrade's sandbox has no usable market data, even while orders go to `sandbox`.

## Considered options

- **The automation Plugin calls the tastytrade Plugin directly.** Rejected: every consuming Plugin would have to be rewritten for each new broker, and the core couldn't enforce previews, Client Order IDs, Trade Grants or the Trading Switch in one place.
- **A separate "Brokerage Account" beside Portfolios.** Rejected: the same holding would appear twice, and the ledger and the broker would drift apart with no rule for which one wins.
- **Linked Portfolio Positions computed from imported fills.** Rejected: average cost over a 365-day import window can't match the broker's cost basis, its corporate actions or its assignments. The broker already knows what is held.
- **A paid Plugin.** Rejected: ADR-0008 sells hosted APIs, and here the user's credentials and data must never pass through a server we run. tastytrade's terms also forbid passing its data on to third parties.

## Consequences

- An order sent by mistake costs real money and can't be undone. That is why the safety rules above are part of the core contract and not left to each Broker.
- Accounts on tastytrade's personal OAuth apps are limited to the owner's own account. OpenTerminal stays self-hosted and single-user, and a hosted multi-user version would need tastytrade's third-party verification.
- Quotes shipped first (#193), through `registerMarketDataSource`. The core's quote path is a per-symbol waterfall rather than one `withFallback` call, so the switched-on Plugins' quote sources are asked first, in `plugins` config order. Each symbol a source leaves out (or every symbol, when it throws or times out) goes on to the next source and then to the built-in waterfall, and a source's calls are recorded in the provider health stats as `plugin:<id>`.
- Price Bars and option chains followed (#194) as the `priceBars` and `optionChains` kinds. A Plugin's Price Bar source goes at the front of the price-history service's `withFallback` chains and is asked by range at the stored Bar Intervals (5m, 1h, 1d), so its bars are stored like any other Price Bars (ADR-0009) and stay stored after the Plugin is switched off; the 15m, 1wk and 1mo bars are aggregated from them as usual. An option chain source is asked for one expiration at a time, and its answer is cached for a minute under a key naming the source, so a switched-off Plugin's chain is never served. Its contracts may carry delta, gamma, theta, vega and implied volatility: the core keeps a supplied delta (working it out only when missing), and the option chain widget shows the greeks when they are there. The credit-spread universe scan asks for chains as a bulk feature and stays on the built-in sources. The order set in Settings › Plugins (#195) builds on the same registry: it is stored per kind as the Setting `marketData.<kind>.order` (stored only, no env var), read by the registry on every request, so every kind's routing follows it with no restart. A Plugin it names that has since been removed is skipped, and a source it doesn't name follows the named ones in `plugins` config order. A cached option chain is keyed by the switched-on sources in their current order, so after a reorder the new first source is asked; Price Bars already stored stay stored whichever source fetched them, and the order decides who serves the ranges still missing.
- Importing a Linked Portfolio's fills followed (#197). A fill becomes a Transaction with `source = broker` and the Broker's fill and order ids, and a unique index on the fill id per Portfolio keeps re-imports, catch-ups and live fills from duplicating one. The Legs of an order that trades more than one instrument share a `spread_id`; the fills of a single-instrument order, such as one filled in parts, don't. `portfolio_links` records how far back the imported history goes and when the fills were last fetched; a catch-up asks again from a day before that, for fills a Broker reports late. The live stream is the optional `Broker.subscribeFills` (an optional 1.2.0 addition, so the version stays 1.2.0); a Broker without one is polled every 30 seconds, a streamed one is still caught up every 5 minutes in case its stream missed a fill, and the web app refetches a Linked Portfolio's Transactions and Positions on the same interval. Fill fees aren't stored yet.
