<div align="center">

# El Dorado

**A Terminal‑style workspace for the rest of us — built entirely on free, public market data.**

Dark. Dense. Keyboard‑driven. Zero paid API keys, zero subscriptions.

[![Fork of ErTasselli/OpenTerminal](https://img.shields.io/badge/fork%20of-ErTasselli%2FOpenTerminal-lightgrey)](https://github.com/ErTasselli/OpenTerminal)
[![Stack](https://img.shields.io/badge/stack-Next.js%20%2B%20Express%20%2B%20TypeScript-orange)](#-tech-stack)
[![License: MIT](https://img.shields.io/github/license/CrimsonCowLabs/el-dorado)](LICENSE)
[![No API Key Required](https://img.shields.io/badge/data-no%20API%20key%20required-brightgreen)](#-data-sources)
[![Open issues](https://img.shields.io/github/issues/CrimsonCowLabs/el-dorado)](https://github.com/CrimsonCowLabs/el-dorado/issues)

<br/>

<img src="docs/screenshots/dashboard.png" alt="El Dorado dashboard — live chart, quote panel, watchlist, news and macro indexes" width="100%" />

</div>

<br/>

## 🍴 About this fork

El Dorado is a Crimson Cow Labs fork of [ErTasselli/OpenTerminal](https://github.com/ErTasselli/OpenTerminal), the free, keyboard‑first market dashboard described below. Credit for that foundation goes to its author and contributors. The fork branched from upstream at commit [`aed097c`](https://github.com/ErTasselli/OpenTerminal/commit/aed097c) and is maintained on its own: none of its work is contributed back upstream. Its MIT license keeps the original copyright notice beside Crimson Cow Labs' ([LICENSE](LICENSE)).

### Why it exists

Upstream shows you the market. This fork turns it into a workspace that also trades and manages a portfolio:

- **Brokers and Linked Portfolios**: link a brokerage account and see its Positions, balances and fills in the Portfolio widget.
- **One core order path**: every order, whether from the order ticket, a confirmed Pending Order or a Plugin, gets an Order Preview, a Client Order ID, the Trading Switch and an Audit Log Entry. An Order Preview with warnings stops the order until you tick **I've read these warnings**; a Plugin can never send past them.
- **Options strategies**: option positions, Credit Spreads tracked as one Position, and multi‑leg orders.
- **An AI assistant that can act through gated writes**: it proposes ledger changes (Pending Actions) and orders (Pending Orders), and nothing happens until you confirm ([ADR-0002](docs/adr/0002-ai-assistant-expansion-is-internal-ledger-only-with-gated-writes.md)).
- **An extension point for add‑ons**: the [Plugin API](#-plugins).

### Open core and plugins

The core stays MIT and self‑hosted, and nothing that is free today moves behind a paywall ([ADR-0008](docs/adr/0008-paid-plugins-sell-hosted-apis-through-build-time-npm-plugins-with-no-licensing-code-in-core.md)). Add‑ons are Plugins: npm packages compiled into the build that add widgets, AI tools, API routes, Market Data Sources and Brokers through the Plugin API ([ADR-0011](docs/adr/0011-brokers-and-market-data-sources-are-core-plugin-api-contracts-and-the-broker-owns-a-linked-portfolio.md)).

A paid Plugin sells access to a hosted API. Its client package is MIT like any other Plugin; its premium features call the hosted API with your License Key, one key per account, covering every Plugin that account has bought ([ADR-0010](docs/adr/0010-first-run-setup-stores-settings-in-sqlite-with-env-overrides-and-one-account-license-key.md)). The hosted API is the only place a key is checked. The core has no licensing or enforcement code, and a missing or rejected key only disables the panels that need it.

### How it differs from upstream

- **Brokers and trading**: Broker and Market Data Source contracts in the Plugin API ([ADR-0011](docs/adr/0011-brokers-and-market-data-sources-are-core-plugin-api-contracts-and-the-broker-owns-a-linked-portfolio.md)); Linked Portfolios that import their Broker's fills; an order ticket for single‑leg and multi‑leg (up to 4 Legs) orders; an open‑orders widget that replaces and cancels working orders; Pending Orders proposed from AI chat; Trade Grants that let a Plugin trade through the core; extended‑session orders ([ADR-0013](docs/adr/0013-orders-name-their-market-sessions-in-a-separate-optional-field.md)). Brokers come from the paper‑broker plugin, the [tastytrade plugin](#use-tastytrade-for-market-data-and-your-accounts) and the [Robinhood plugin](#use-robinhood-for-market-data-and-your-accounts).
- **Plugins and setup**: the [Plugin API](#-plugins) and its [example plugin](#try-the-example-plugin) ([ADR-0008](docs/adr/0008-paid-plugins-sell-hosted-apis-through-build-time-npm-plugins-with-no-licensing-code-in-core.md)); the Plugins page to switch plugins on and off, edit Plugin Settings, check a plugin's status and paste the License Key; the first‑run Setup Wizard and Tour; Settings stored in SQLite with env vars on top ([ADR-0010](docs/adr/0010-first-run-setup-stores-settings-in-sqlite-with-env-overrides-and-one-account-license-key.md)); a [batteries‑included image](#-docker) with every first‑party plugin but the example installed and switched off.
- **AI assistant**: Ollama Cloud ([ADR-0001](docs/adr/0001-ollama-cloud-uses-native-api-not-anthropic-shim.md)), self‑hosted Ollama, Groq and [OpenAI Codex](#openai-codex-sign-in-with-chatgpt) (signed in with a ChatGPT account, [ADR-0014](docs/adr/0014-openai-codex-llm-provider-signs-in-with-a-chatgpt-device-code-on-the-codex-backend.md)) as LLM Providers beside Anthropic; a [Fallback Provider](#rate-limit-fallback) on rate limits; image input with a [Vision Model](#vision-models) ([ADR-0003](docs/adr/0003-image-input-adds-a-vision-model-not-a-second-active-provider.md)); Tool Calls for research (quotes, option chains, news) and ledger lookups; Memory Entries; Pending Actions; the append‑only Audit Log ([ADR-0002](docs/adr/0002-ai-assistant-expansion-is-internal-ledger-only-with-gated-writes.md)).
- **Options and portfolio**: option positions in the ledger; Credit Spreads shown as one row with live P&L and a hold, close, roll or let‑expire recommendation ([ADR-0004](docs/adr/0004-credit-spreads-link-legs-via-spread-id-not-a-new-table.md)); a daily Credit Spread Scanner over the S&P 500 and Nasdaq 100; Black‑Scholes delta and implied volatility on the option chain.
- **Congress trades**: Senate eFD and House Clerk disclosure scanners and the Bargo feed ([ADR-0005](docs/adr/0005-congress-trades-source-government-portals-not-third-party-aggregators.md), [ADR-0007](docs/adr/0007-bargo-is-senate-daily-sync-primary-and-house-fallback-not-a-full-replacement.md)), ingested daily, with a feed widget that can also show one symbol's trades.
- **Charts and data**: the Price Bar store, a separate SQLite file with incrementally refreshed daily series, stored intraday bars and an "as of" fallback when every source fails ([ADR-0009](docs/adr/0009-price-bars-live-in-their-own-sqlite-file-behind-a-narrow-store-interface.md)); indicator warmup bars; extended‑hours bars behind the chart's EXT toggle; one market calendar for 23/5 Market Sessions and per‑symbol options windows ([ADR-0012](docs/adr/0012-one-market-calendar-package-defaults-to-nyse-arca-23x5-sessions-and-the-options-window.md)); a market‑data cache that survives restarts; Finnhub and Kraken fallback tiers; more news sources (see [Data sources](#-data-sources)).

<br/>

## Why El Dorado?

Real trading terminals cost **$2,000+ a month**. Most retail dashboards either lock the good stuff behind a paywall or run on a single flaky data source that breaks the moment you actually need it.

El Dorado takes a different approach: it stitches together several **free, publicly documented (or reverse‑engineered but widely used) market data endpoints** — the same ones that power major finance sites' own front ends — into one fast, keyboard‑first, widget‑based dashboard that runs entirely on your machine. The core market data (quotes, Price Bars, option chains, crypto, news) has automatic fallback chains, so a single source's hiccup never takes the whole app down.

No signup. No credit card. No rate‑limited demo tier. Clone it, `npm install`, and you have a live terminal in under a minute.

<br/>

## ✨ Features

- 🖥️ **Widget-based workspace** — drag, resize, add, and remove panels (`react-grid-layout`); your layout is saved locally and restored on reload
- ⌘K **global command palette** — instantly search stocks, ETFs, and crypto and jump straight to them
- 📈 **Professional charting** (via [`lightweight-charts`](https://github.com/tradingview/lightweight-charts)) — TradingView's layout: a top bar with symbol search (or just type a symbol on the chart), Bar Interval (1m, 5m, 15m, 30m, 1h, 4h, 1D, 1W, 1M), chart type (candlesticks, hollow candles, Heikin Ashi, bars, line, step line, area, baseline, high-low and columns), a visible-range volume profile (VP) with its point of control, 70% value area and the row count you choose, redrawn as you scroll, a TPO (market profile) of each of the last 10 days' regular hours, its half hours lettered A, B, C... by price with the point of control and 70% value area, at each day on the chart (stocks; not crypto or Spreads), your working orders (at their limit or stop price) and open positions (at their average price, with the quantity and unrealized P&L at the live price) from your Linked Portfolios as lines with their prices on the price axis, each named with its Portfolio, a right-click on a price to buy or sell there (a limit or a stop, by where it is from the last price) in the order ticket, filled in and opened over the chart, to preview and place as any other order, an order line dragged to a new price (mouse or touch; Escape gives it up) to open the Order Preview of its replacement over the chart, sent only when you confirm it there and put back if you don't, an Indicators dialog to search, add (any number, several copies of one with different settings), edit the parameters, colours and widths of, and remove Indicators (over the price: SMA, EMA, WMA, VWAP, Bollinger Bands, Keltner Channels, Donchian Channels, Ichimoku Cloud with its cloud drawn ahead of the last bar, Parabolic SAR and Supertrend; in their own panes: RSI, MACD, Stochastic, Stoch RSI, ATR, ADX/DMI, CCI, OBV, MFI, Williams %R and Volume with its moving average; each with TradingView's default settings; and any a plugin registers), oscillators in panes of their own that can be resized, an Overlays menu that marks earnings dates, recent insider trades and recent Congress trades (and any a plugin registers) on the bars they fall on, with the details on hover or tap, and EXT; 8 Chart Windows along the bottom as zoom presets (1D → MAX); older bars load as you scroll left; an OHLC legend that follows your cursor with every active indicator's value; a Maximize button (Esc restores the grid); and bar replay, which hides every bar after one you click, then steps on a bar (Shift+→) or plays at 1×, 3× or 10×, the indicators, overlays and compared lines following the replayed bars, until you exit to the live chart. Multi‑chart layouts: put widgets in a colour link group from the ⛓ in their title bar, and they share a symbol (amber is the active symbol); the charts of a group can share their Bar Interval, crosshair (tracking the same time across Bar Intervals) and time scroll too, and the sidebar's Tile charts lays out 2, 4 or 6 charts at once, all kept in your Workspace. **+ Compare** adds other symbols (up to 6) as percent-change lines from the first bar in view, which moves as you scroll; the price scale reads in percent while any are shown, and each has a legend row with its change and a × to remove it. A left Drawings toolbar has the line tools (trend line, ray, extended line, horizontal line and ray, vertical line), a rectangle, a Fib retracement with levels you edit and turn on or off, a parallel channel, text with its own words and size, and a measure that gives the change, the percent, the bars and the time between two points, each placed, moved, restyled, locked, hidden and deleted by mouse or touch, with a magnet that snaps to the bars' OHLC, Alt+T, Alt+H, Delete, and undo and redo (Ctrl+Z, Ctrl+Shift+Z); your Drawings are kept on your server per symbol, so every chart of the symbol, at any Bar Interval and on any device, shows them. Each chart remembers its interval, view, chart type, volume profile, TPO, order and position lines, indicators, overlays, compared symbols, EXT and pane sizes in your Workspace, on every device. Indicators are calculated on your server, the same values your server sees, over as many warmup bars from before the window as their longest lookback needs, an EXT toggle (1D, 5D, 1M) adds dimmed extended‑hours bars, and stored Price Bars are shown with an "as of" time when every source fails
- 🔔 **Price Alerts** — checked by your own server against live quotes from your Market Data Sources, so they fire with no browser open: crossing, crossing up, crossing down, greater than or less than a price, once or once per bar of a Bar Interval, in the Market Sessions a stock alert names (crypto is watched at all hours). Make one from a chart's Alert button, a right‑click on a price, or Alt+A; or put one on a trend line, ray, extended line or horizontal line or ray, from the Drawing's Alert button or Alt+A while it is selected, and it follows the line where it is now, slope and all: moving the Drawing moves the alert, and deleting it asks whether the alert goes too or stays on the price (undo brings back the Drawing and any alert deleted with it). Or put one on an Indicator, from its Alert button in the chart's Indicators dialog: the price crossing its line, two lines crossing (SMA 20 through SMA 50) or a line crossing a level (RSI through 70), checked on the bars of the alert's Bar Interval with the same calculation, bars and warmup the chart uses, so it fires on the bar where the cross happens; one on a Plugin's Indicator waits, marked paused, while the Plugin is switched off. Active alerts show as lines on the chart (an alerted Drawing is marked "Alert"), and the Price Alerts widget lists, edits, pauses and deletes them. What fires shows in the app (the TopBar's ALERTS lamp, on your next visit too) and, once you set them up under Settings › Alert delivery with a Test button each, on your own ntfy topic and Telegram bot; each message names the source of the price and whether it was real‑time or delayed
- 💹 **Quote panel** — last / bid / ask / OHLC, volume, market cap, P/E, EPS, dividend yield, 52‑week range, beta, shares outstanding
- 📰 **News feed** — aggregated and de‑duplicated from RSS feeds, press releases and SEC EDGAR filings (plus Finnhub news with a key), per‑symbol or global
- 🔎 **Full‑market screener** — filter by sector, market cap, % change, and volume across the entire US equity market, sortable on every column
- 🗺️ **Live sector heatmap** — treemap sized by market cap, colored by daily % change, refreshing every few seconds
- ⛓️ **Options chain** — calls and puts side‑by‑side with strike, bid/ask, volume, open interest, ITM highlighting, Black‑Scholes delta and implied volatility, and the underlying's options trading window
- 🪙 **Crypto board** — top assets with 7‑day sparklines, BTC/ETH dominance, and full OHLCV charting for any listed coin
- 🏦 **Macro dashboard** — live US Treasury yield curve, VIX, and major index/commodity proxies
- 💼 **Portfolio tracker** — log stock and option Transactions, track average cost, realized & unrealized P&L (persisted in SQLite); enter Credit Spreads as one Position with live P&L and a management recommendation; or link a Broker account as a Linked Portfolio
- 🧾 **Trading** — an order ticket for single‑leg and multi‑leg orders with an Order Preview before every send, an open‑orders widget to replace or cancel working orders, and extended‑session orders, through a Broker plugin; a global Trading Switch turns all orders off
- 🎯 **Credit Spread Scanner** — a daily scan of the S&P 500 and Nasdaq 100 for credit‑spread candidates
- 🏛️ **Congress trades** — Senate and House stock‑trade disclosures, ingested daily, as a global feed or for one symbol
- 📅 **Calendar** — economic events (Fed, ECB, CPI, NFP and more) with consensus forecast, previous reading and, for the major US/EU releases, the actual outcome; plus a per‑watchlist earnings calendar with click‑through history showing forecast vs. actual EPS for the last several quarters and the stock's next‑day price move
- 🤖 **AI assistant** (optional) — ask questions about the symbol you're looking at, powered by the LLM Provider you choose (Claude, Ollama, Groq or OpenAI Codex), fully context‑aware of the terminal's current data. It can look up quotes, option chains, news and your Transactions, read your settings (is trading on, which provider, why a Broker failed, with a link to each; never a secret's value), explain how to do things in the app (link a Broker account, import a statement, fix BROKER UNAVAILABLE) in short steps with a link to the place, read images, keep Memory Entries, and propose Transactions, orders and changes to your own settings (turn trading off, switch a Broker back to the sandbox, revoke a Trade Grant, switch its own LLM Provider, model or Fallback Provider to one whose key already works, from your next message; for an Admin, Shared AI, the Market data order and switching a Plugin on or off, naming the Linked Portfolios a Broker's switch-off would freeze, which are the server's) that wait for your confirmation; it never turns trading on, moves to production, gives a Trade Grant or touches sign-in, and gives you the steps instead; every step is in the Audit Log
- 🧩 **Plugins** — add widgets, AI tools, routes, Market Data Sources and Brokers, switched on and off on the Plugins page (see [Plugins](#-plugins))
- 🧭 **Setup Wizard and Settings** — configure everything in the UI on first run, with a Tour of the workspace; no file to edit
- ⚡ **Near real‑time updates** — quotes and indexes refresh every second with a subtle flash on change, so you always know what just moved
- ⌨️ **Keyboard shortcuts** everywhere — `⌘K` to search, `⌥1`–`⌥9` to add any widget

<br/>

## 📸 A closer look

### Charting

Candlesticks, hollow candles, Heikin Ashi, bars, line, step line, area, baseline, high-low, columns or volume candles at nine Bar Intervals, a visible-range volume profile, a daily TPO (market profile), with 8 Chart Windows as zoom presets, older bars loaded as you scroll left, any number of technical indicators with their own settings and resizable panes, and a live legend under your cursor showing OHLC, volume, and every active indicator's value for the bar you're pointing at. Maximize a chart to fill the Workspace; Esc restores the grid. Replay any chart from a bar you pick, a step at a time or at 1×, 3× or 10×. Link charts by colour group to share a symbol, and optionally their Bar Interval, crosshair and time scroll, and tile 2, 4 or 6 of them from the sidebar. Draw trend lines, rays, extended lines, horizontal lines and rays, and vertical lines from the toolbar on the chart's left; they're kept on your server for each symbol, so they stay where you put them at every Bar Interval and on every device.

<img src="docs/screenshots/chart.png" alt="Candlestick chart with SMA/RSI/MACD indicators and hover legend" width="100%" />

<br/>

### Live sector heatmap

The whole US equity market as a treemap — sized by market cap, colored by daily % change, refreshing every few seconds so nothing you're watching ever goes stale.

<img src="docs/screenshots/heatmap.png" alt="Live sector heatmap of the US equity market" width="100%" />

<br/>

### Crypto

Top assets with 7‑day sparklines and BTC/ETH dominance — click through to full OHLCV candlestick charting for any listed coin, same charting engine as stocks.

<img src="docs/screenshots/crypto.png" alt="Crypto board with sparklines and dominance" width="100%" />

<br/>

### News

Headlines aggregated and de‑duplicated across multiple sources, filterable per‑symbol or global, so you're never digging through five tabs to catch up.

<img src="docs/screenshots/news.png" alt="Per-symbol and global news feed, aggregated and de-duplicated" width="100%" />

<br/>

## 🗂 Data sources

No paid API, no keys, and no single point of failure — the core endpoints have fallback chains, and results are cached with a stale‑while‑revalidate strategy so a temporary outage never blanks out the UI. The last‑known values are kept in `DATA_DIR/cache.db`, so they survive a restart. Price Bars are kept in their own store, `DATA_DIR/price-bars.db` ([ADR-0009](docs/adr/0009-price-bars-live-in-their-own-sqlite-file-behind-a-narrow-store-interface.md)): daily series are refreshed incrementally, 1D, 5D and 1M bars are stored too, and when every source fails the chart shows the stored bars with an "as of" time. A switched‑on plugin's Market Data Source (such as [tastytrade](#use-tastytrade-for-market-data-and-your-accounts)) is asked first for quotes, Price Bars and option chains, ahead of the sources below.

| Data | Primary source | Fallback |
|---|---|---|
| Quotes (stocks/ETFs) | Nasdaq public quote API | Yahoo Finance → Stooq → Finnhub (with a key) |
| Fundamentals (P/E, EPS, beta, div yield) | TradingView scanner API | — |
| Daily Price Bars (6M → MAX) | Nasdaq chart API | Yahoo Finance → Stooq → Finnhub (with a key) |
| Intraday Price Bars (1D, 5D, 1M), with extended hours | Yahoo Finance | Finnhub (with a key, regular hours only) |
| Symbol search | TradingView symbol search | Yahoo Finance |
| Full‑market screener / heatmap | TradingView scanner API (live, whole US market) | — |
| Options chain | Nasdaq option‑chain API | Yahoo Finance |
| Options trading windows | Snapshot of Cboe's underlying reference file, bundled with the app | — |
| News (per‑symbol) | Yahoo Finance RSS, Google News RSS, Nasdaq press releases, SEC EDGAR filings, all merged | Finnhub company news is merged in with a key |
| News (global) | Google News RSS, Federal Reserve press releases, MarketWatch, CNBC, all merged | Finnhub market news is merged in with a key |
| Crypto quotes | Binance public API | The stock quote chain above |
| Crypto board | CoinGecko | Binance public API → Kraken |
| Crypto Price Bars | Binance public API (klines) | — |
| Congress trades (Senate) | Bargo API (daily sync) | Senate eFD (also used for backfill) |
| Congress trades (House) | House Clerk disclosure filings | Bargo API |
| Macro (Treasury yields, VIX) | FRED (Federal Reserve) | — |
| Economic calendar (schedule, forecast, previous) | Forex Factory public feed | — |
| Economic calendar (actual — Fed / ECB / CPI / NFP only) | FRED (Federal Reserve) | — |
| Earnings calendar (next/last date, EPS estimate) | TradingView scanner API | — |
| Earnings history (forecast vs. actual, surprise %) | Nasdaq earnings‑surprise API | — |

> ⚠️ These are public endpoints, not officially licensed data feeds — treat prices as delayed/indicative, not execution‑grade. See [`server/src/providers/`](server/src/providers) — each provider is a small, isolated module, so swapping or adding a data source is a 30‑minute job.

An optional free Finnhub key (entered in the Setup Wizard or Settings, or set as `FINNHUB_API_KEY`) adds one more quote/history fallback tier and a structured (non-RSS) news fallback source (Finnhub's company/market news). The app works fine without it, with one fewer tier and the RSS news sources only.

Congressional trades use Bargo's free API, which works without a key. An optional free Bargo key (under Settings › **Advanced**, or set as `BARGO_API_KEY`) only raises its rate limit.

<br/>

## 🚀 Quick start

```bash
git clone https://github.com/CrimsonCowLabs/el-dorado.git
cd el-dorado
npm install
npm run dev
```

Open **http://localhost:3000** and the **Setup Wizard** walks you through it. (API health: **http://localhost:4000/api/status**.)

There's no file to edit. The wizard starts by creating your account, the first Admin's username and password (see [Signing in](#signing-in)). It then covers choosing an LLM Provider (or skipping AI for now), its key (or, for OpenAI Codex, a ChatGPT sign-in) and model with a connection test, and an optional Finnhub key. Every step after the account can be skipped, Esc included, and it shows only once per install, in every browser. Anything you enter there can be changed later in Settings (gear icon in the top bar), and values already set by environment variables show as "set by environment".

### Optional: AI assistant

The AI chat assistant is powered by a pluggable **LLM Provider**: Anthropic Claude (the default), Ollama Cloud, a self-hosted Ollama server, Groq, or OpenAI Codex. Pick one in the Setup Wizard or in Settings, paste its key (or, for self-hosted Ollama, its base URL; for OpenAI Codex, sign in with ChatGPT), and use **Test connection** to check it before saving. The chat UI and behavior are identical whichever you pick. Without a configured provider, everything else still works; the AI widget just shows a friendly "unavailable" message instead of failing.

**Each User brings their own LLM Provider** ([ADR-0021](docs/adr/0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md)): their own key, base URL, model or ChatGPT sign-in, set in their own Settings › **AI**, where nobody else sees it. The first Admin's LLM Provider is the server's. An Admin can turn on **Shared AI** in Settings › **Advanced** to let Users without one of their own use the server's; it's off by default, so nobody spends the server's tokens or plan unasked. A User with neither sees the AI widget's set-up message. Upgrading keeps the LLM Provider you had: it becomes the first Admin's.

You can paste or drag a screenshot into the AI Assistant's chat input and ask about it. Claude and OpenAI Codex see images with their regular model; Ollama and Groq may need a separate vision model, set under Settings › AI's **Advanced** fields (see [Vision models](#vision-models) below).

#### OpenAI Codex (sign in with ChatGPT)

The `openai-codex` LLM Provider uses a ChatGPT account instead of an API key ([ADR-0014](docs/adr/0014-openai-codex-llm-provider-signs-in-with-a-chatgpt-device-code-on-the-codex-backend.md)). Choose **OpenAI Codex (sign in with ChatGPT)** in the Setup Wizard or in Settings and press **Sign in with ChatGPT**: it shows a short code to enter at OpenAI's sign-in page, on any computer, and the panel updates by itself once you do. The sign-in is kept on the server, as the signed-in User's own, and never reaches the browser. Signing out deletes it from El Dorado; you can also end the session from ChatGPT's Settings › Security.

- **It uses your ChatGPT plan's Codex allowance**, not API billing. When the plan's Codex limit is reached, the chat says when it resets, or hands the request to the [Fallback Provider](#rate-limit-fallback) if one is set.
- **It needs device code login enabled** for your ChatGPT account: turn it on in ChatGPT's Settings › Security, or, on a workspace account, ask your workspace admin to allow it.
- **It relies on an unofficial OpenAI endpoint** (the Codex backend at `chatgpt.com/backend-api/codex`), which may change or stop working without notice.
- **Test connection** lists the models your account can use and checks `LLM_MODEL` against them (blank means the default, `gpt-6.2-sol`). It reports when you aren't signed in, and an unknown model lists the ones it found.
- **As the Fallback Provider**: OpenAI Codex can also be the Fallback Provider. Sign in while it's the Active Provider (the sign-in panel shows only then), then switch the Active Provider back and choose OpenAI Codex as the Fallback Provider under Settings › AI. As a fallback it uses its own default model, since `LLM_MODEL` names the Active Provider's model.

### Configuring with environment variables (advanced)

You don't need any environment variables: everything the Setup Wizard and Settings offer is saved on the server (in `DATA_DIR/terminal.db`) and applies with no restart (a plugin switched on or off reaches the web UI on the next page load). Environment variables are for scripted or Docker deployments, and for deployment settings the UI never offers (see [Env-only settings](#env-only-settings) below). [`.env.example`](.env.example) lists every runtime one (the build-time `GIT_SHA` is under [Updating](#updating)).

- **An env var always wins.** If a variable is set and not empty, it overrides the value saved in the UI, and Settings shows that field as "set by environment" and won't let you edit it there. Unset it to manage the value from the UI again.
- **Where to set them.** `docker compose` reads a `.env` file next to `docker-compose.yml` (or your shell) and passes the variables listed in `docker-compose.yml`'s `environment:` blocks to the containers. `npm run dev` and `npm start` read a `.env` file at the repo root (copy [`.env.example`](.env.example) to start one); you can also export the variables in your shell, as in the examples below. A variable exported in the shell wins over the same one in `.env`, and an empty value (`KEY=`) counts as unset. `.env` is read once at startup, so restart after editing it. The api and the web app both see the same `.env`, so an `API_KEY` set there reaches both.

#### LLM Provider

These set the first Admin's LLM Provider, which is the server's; every other User sets up their own in Settings › AI, and the env vars never become theirs. Set `SHARED_AI=true` (or turn on Shared AI in Settings › Advanced) to let Users without one use the server's.

```bash
# Anthropic (default — LLM_PROVIDER can be left unset)
export ANTHROPIC_API_KEY=sk-ant-...
npm run dev
```

```bash
# Ollama Cloud
export LLM_PROVIDER=ollama-cloud
export OLLAMA_API_KEY=...
npm run dev
```

```bash
# Self-hosted Ollama (e.g. `ollama serve` on your own machine/network) — no API key,
# no Authorization header ever sent; OLLAMA_BASE_URL is required and used as-is.
export LLM_PROVIDER=ollama
export OLLAMA_BASE_URL=http://localhost:11434
npm run dev
```

```bash
# Groq — OpenAI-compatible chat-completions API
export LLM_PROVIDER=groq
export GROQ_API_KEY=gsk_...
npm run dev
```

```bash
# OpenAI Codex — no key to set: sign in with ChatGPT in Settings once the app is running
# (see "OpenAI Codex (sign in with ChatGPT)" above).
export LLM_PROVIDER=openai-codex
npm run dev
```

```bash
# Optional: fall back to a self-hosted Ollama server when the active provider
# (Groq here) rate-limits a chat request -- see FALLBACK_LLM_PROVIDER below.
export LLM_PROVIDER=groq
export GROQ_API_KEY=gsk_...
export FALLBACK_LLM_PROVIDER=ollama
export OLLAMA_BASE_URL=http://localhost:11434
export OLLAMA_MODEL=llama3.1
npm run dev
```

Every variable in this table can also be set in the Settings modal (gear icon in the top bar): the provider, its key or base URL and `LLM_MODEL` in the main section, and the rest under **Advanced**.

| Env var | Applies to | Default |
|---|---|---|
| `LLM_PROVIDER` | all | `anthropic` (`none` turns AI off) |
| `ANTHROPIC_API_KEY` | `anthropic` | — |
| `OLLAMA_API_KEY` | `ollama-cloud` | — |
| `OLLAMA_BASE_URL` | `ollama-cloud`, `ollama` | `https://ollama.com` for `ollama-cloud`; **required** (no default) for `ollama` |
| `GROQ_API_KEY` | `groq` | — |
| `LLM_MODEL` | whichever provider is active | `claude-opus-4-8` (Anthropic) / `gpt-oss:120b` (Ollama Cloud/self-hosted) / `openai/gpt-oss-120b` (Groq) / `gpt-6.2-sol` (OpenAI Codex) |
| `OLLAMA_VISION_MODEL` | `ollama-cloud`, `ollama`, only when a chat turn has an image attached | falls back to `OLLAMA_MODEL`, then `LLM_MODEL` |
| `GROQ_VISION_MODEL` | `groq`, only when a chat turn has an image attached | none — image attachments are declined with a clear error until this is set |
| `FALLBACK_LLM_PROVIDER` | all, only when the active provider's chat request is rate-limited (HTTP 429) | unset — no fallback behavior at all |
| `OLLAMA_MODEL` | `ollama-cloud`, `ollama` | falls back to `LLM_MODEL`; checked *before* it, so this provider still resolves a model of its own when it's only serving as `FALLBACK_LLM_PROVIDER` for some other active provider |

#### Rate-limit fallback

Set `FALLBACK_LLM_PROVIDER` (or the Fallback Provider under Settings › AI) to another `LLM_PROVIDER` key (e.g. `ollama`) to transparently retry a chat request against that provider when the active one returns HTTP 429 (rate limited) — the response shape to the client is unchanged either way, and the Audit Log records a `fallback` event when this fires. The fallback decision is made once per request: once triggered, every remaining round of that request's tool-calling loop (including vision-model resolution) keeps using the fallback provider, never reverting to the primary mid-request. If the fallback's own call also fails, that error is returned as-is — there's no second hop. This is strictly opt-in: leaving `FALLBACK_LLM_PROVIDER` unset disables it entirely, regardless of which provider is active. Since `LLM_MODEL` holds the *active* provider's model id, a self-hosted Ollama server acting only as a fallback usually needs its own `OLLAMA_MODEL` set too (see the table above and the example above it). OpenAI Codex can be the fallback too, using its own default model: sign in with ChatGPT while it's the Active Provider first (see [OpenAI Codex](#openai-codex-sign-in-with-chatgpt)), since that's the only place the sign-in panel shows.

#### Vision models

Anthropic's Claude models see images natively under `LLM_MODEL`. Under `LLM_PROVIDER=ollama-cloud` or `ollama`, an image-bearing turn prefers `OLLAMA_VISION_MODEL` — set it to a separate, vision-capable model (e.g. a Llama vision model) if the regular `LLM_MODEL` for that provider is text-only (e.g. the `gpt-oss:120b` default). If `OLLAMA_VISION_MODEL` isn't set, the turn falls back to `OLLAMA_MODEL`, then the regular `LLM_MODEL`, instead of erroring — many Ollama models already handle both text and vision, so this is often all that's needed. Under `LLM_PROVIDER=groq`, an image-bearing turn requires `GROQ_VISION_MODEL` (e.g. a Qwen vision model) to be set explicitly — Groq's default text model isn't vision-capable, so there's no safe fallback, and the request is rejected with a clear 400 naming `GROQ_VISION_MODEL` rather than silently sending the image somewhere that can't see it. An attached image is saved once to disk under `DATA_DIR` and served back by a reference id; chat history and the Audit Log reference that id rather than re-embedding raw bytes, and only the most recent turn's image is ever resent to the provider as a conversation continues.

#### Anthropic-compatible endpoint

- `ANTHROPIC_BASE_URL` (also under Settings › AI) — point the `anthropic` provider at an Anthropic-compatible endpoint (a self-hosted gateway, an EU-hosted relay, etc.) instead of api.anthropic.com. Pair with `LLM_MODEL` above when that endpoint serves models under different ids.

#### Env-only settings

These never appear in the UI. To use one under Docker that compose doesn't pass ("no" in the first table, and every variable in the other two), add it to the api service's `environment:` block, either with a value (`- SEC_EDGAR_CONTACT=you@example.com`) or in the `${VAR:-}` form the file uses elsewhere. As everywhere else, an empty value counts as unset and keeps the default, and so does a non-numeric value for a number. `API_PORT` and `ELDORADO_CONFIG` are the exceptions: under Docker, change the published ports instead, and a plugin list is baked into the image (see [Plugins](#-plugins)). For `npm run dev` / `npm start`, put them in `.env` or export them in your shell. `FINNHUB_API_KEY` and `BARGO_API_KEY` (market data) and `ELDORADO_LICENSE_KEY` and the `ELDORADO_PLUGIN_<ID>_*` variables (plugins) are Settings with an env override, listed in [`.env.example`](.env.example).

**Server and web app**

| Env var | Read by | Default | Passed by compose |
|---|---|---|---|
| `DATA_DIR` | api | `data/` at the repo root | fixed to `/app/data` |
| `API_HOST` | api | `127.0.0.1` (see [Security defaults](#security-defaults)) | fixed to `0.0.0.0` (still published on `127.0.0.1` only) |
| `API_PORT` | api | `4000`; change `API_URL` to match | no (compose assumes `4000`) |
| `API_KEY` | api, web | generated on first run and saved to `DATA_DIR/.api-key` | yes |
| `WEB_ORIGIN` | api | `http://localhost:3000` | yes |
| `TRUST_PROXY` | api | unset (only `1` turns it on; see [Security defaults](#security-defaults)) | yes |
| `ELDORADO_CONFIG` | api, web build | `eldorado.config.json` at the repo root | no |
| `API_URL` | web | `http://localhost:4000` | fixed to `http://api:4000` |
| `API_KEY_FILE` | web | `data/.api-key` at the repo root; set it if you moved `DATA_DIR` | fixed to `/app/data/.api-key` |

`DATA_DIR` holds everything El Dorado keeps: `terminal.db`, `cache.db`, `price-bars.db`, `images/` (attached chat images), `.api-key`, and `plugins/<id>`, each plugin's own Plugin data directory (Plugin API 2.12.0, #150), made the first time the plugin asks for it. El Dorado never deletes a plugin's directory, not when the plugin is switched off or upgraded and not when it is removed from the `plugins` config, so delete `DATA_DIR/plugins/<id>` by hand once you no longer want that plugin's data. To back up El Dorado, back up `DATA_DIR` (under Docker, the `terminal-data` volume); that covers plugin data too.

**Tuning**

| Env var | What it sets | Default |
|---|---|---|
| `PROVIDER_FETCH_TIMEOUT_MS` | How long one request to a market-data or disclosure source (or a plugin's hosted API) may take before it's abandoned, in milliseconds | `9000` |
| `HOUSE_CLERK_FETCH_CONCURRENCY` | How many House Clerk filing PDFs are fetched at once | `5` |
| `SCAN_SCHEDULE_DELAY_MINUTES` | Minutes after the 09:30 ET open to run the daily universe scan | `5` |
| `MANAGEMENT_EVAL_OPEN_DELAY_MINUTES` | Minutes after the open for the first re-evaluation of open Credit Spreads | `5` |
| `MANAGEMENT_EVAL_INTERVAL_MINUTES` | Minutes between those re-evaluations during market hours | `60` |
| `MANAGEMENT_EVAL_AFTER_CLOSE_DELAY_MINUTES` | Minutes after the 16:00 ET close for the one extra after-close re-evaluation | `10` |

**Data-source contact and user agents**

| Env var | What it sets | Default |
|---|---|---|
| `SEC_EDGAR_CONTACT` | Contact email in the User-Agent sent to SEC EDGAR, which asks for one; set your own | `admin@example.com` |
| `SENATE_EFD_CONTACT` | The same for the Senate's eFD portal | `SEC_EDGAR_CONTACT`, then `admin@example.com` |
| `HOUSE_CLERK_CONTACT` | The same for the House Clerk's disclosure portal | `admin@example.com` |
| `NASDAQ_USER_AGENT` | Pins the browser User-Agent sent to Nasdaq | unset: each server process picks one from a built-in pool and rotates when it's blocked |
| `YAHOO_USER_AGENT` | Pins the browser User-Agent sent to Yahoo Finance | unset: same as `NASDAQ_USER_AGENT` |

### Signing in

Every page and every `/api` call through the web app needs you to be signed in as a User ([ADR-0016](docs/adr/0016-the-web-app-has-one-owner-account-signed-in-with-a-passkey-or-a-password.md), [ADR-0021](docs/adr/0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md)). The first User, an Admin, is created in the first step of the Setup Wizard. Until it exists, the web app serves only that first step, so create it before you expose the port to anyone else. An install that upgrades from the one-account version keeps all its data, and its account becomes the first Admin.

- **More Users** are added by an Admin in **Settings › Users**. Each gets a temporary password from the Admin, signs in with it, and must choose their own before anything else. With **Sign-up** set to **Closed** (the default) that is the only way in. Set it to **Invite** and an Admin can also press **Make an invite link** there: the link is shown once, to copy and send, works for one person, and expires after 7 days. Whoever opens it chooses their own username and password, becomes a User (not an Admin) and is signed straight in. The list below the button shows each invite as unused, used (and by whom) or expired; **Revoke** stops an unused one working. Switching Sign-up back to Closed stops every invite link working until it is Invite again. Set it to **Open** and anyone who reaches the sign-in page can press **Create account** there and choose a username and password, becoming a User (not an Admin) with no invite. Settings › Users then warns that every User shares the server's market-data quotas (and, with Shared AI on, its LLM Provider), and lets an Admin set a **maximum number of Users** (also `MAX_USERS`), counting every User; once it is reached, Create account disappears, though an Admin can still add Users. Account creation is also limited to 5 tries an hour per client address. Unless `TRUST_PROXY=1` is set (see [Security defaults](#security-defaults)), every visitor arrives from the web app's own address, so those 5 an hour are shared by everyone. There is no CAPTCHA. Each User has their own Portfolios (starting with one named "Main"), chats, Memory, Workspace, Broker credentials and settings, and sees no one else's; an Admin can also change the server's settings but still can't see another User's data. From Settings › Users an Admin can make a User an Admin or not, **reset** their password to a new temporary one (signing them out everywhere; passkeys keep working), **disable** them (they can't sign in and are signed out everywhere) or enable them again, and **delete** them with all their data after typing their username. The last Admin can't be demoted, disabled or deleted, and neither can the first Admin, whose Broker credentials the server's shared market data uses; an Admin can't disable or delete themselves.

- **Passkeys are the default way in**, and the username and password the fallback; either alone is enough. Right after you create the account the Setup Wizard offers to register a passkey (you can skip it), and **Settings › Passkeys › Add a passkey** registers one later, one per device. Once one is registered, the sign-in page leads with **Sign in with passkey**, with **Use password instead** below it. Browsers allow passkeys only over HTTPS (or on `localhost`) and never for a bare IP address, so on plain HTTP to an IP the sign-in page goes straight to the password and says why. Passkeys work only at the `WEB_ORIGIN` origin; see [HTTPS on a tailnet with `tailscale serve`](#https-on-a-tailnet-with-tailscale-serve) to use them from your other devices.
- **Signing in** opens a session that lasts 30 days in that browser. The **⏻** button at the right end of the top bar signs you out, which ends the session on the server.
- **Managing the sign-in** is in Settings. **Passkeys** lists each passkey with its name, when it was added and when it was last used, and renames or removes it (removing asks first; a removed passkey can no longer sign in). **Password** changes the password once you enter the current one, or confirm with a passkey instead; every other session is then signed out. **Sessions › Sign out other sessions** signs out every other browser and device. Whichever you use, the browser you're in stays signed in. You can remove every passkey, but never the password, so you always have a way in.
- **Failed sign-ins are limited**: after 5 wrong passwords within 15 minutes (counting a wrong current password when changing it), signing in or changing the password with a password is refused until those 15 minutes are up, even with the right password. A passkey still signs in. Restarting the api also clears the limit.
- The password is stored only as a salted scrypt hash in `DATA_DIR/terminal.db`, never in plain text, and no API returns it. A passkey is stored only as its public key; its private key never leaves your device.
- **API Tokens** let your own scripts call the API as you. Make one in **Settings › Profile › API Tokens**: name it, choose **Read-only** (it can only read: any call but `GET` is refused) or **Full** (it can do what you can in the web app, except change your password, passkeys or tokens), and when it expires (30, 90 or 365 days, or never). Its value is shown once, to copy; El Dorado keeps only a hash of it. The list shows when each was made, when it expires and when it was last used, and **Revoke** ends one at once. Send it straight to the api, with no `API_KEY`: `curl -H "Authorization: Bearer $TOKEN" http://localhost:4000/api/portfolios`. A disabled or deleted User's tokens stop working, and a User who must still choose their own password is refused until they do.
- **`API_KEY` alone reaches no User's data** ([ADR-0021](docs/adr/0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md)). It names no one, so every route that holds or acts on a User's data (Portfolios, the AI, Memory, the Audit Log, Settings, Users, the Workspace, Drawings, Plugin routes, …) refuses a call with `X-Api-Key: <API_KEY>` and no User with 401 and a message pointing to API Tokens. Call those with an API Token instead. What every User shares still answers with `API_KEY` or without it: market data (quotes, charts, news, …), `/api/status` and `/api/version`. The web app is unaffected: its proxy sends the signed-in User's Web Session with the key.

#### Resetting the password

If you're locked out, an Admin can reset your password in Settings › Users, or anyone with a shell on the server can with a command. It resets the first Admin's password, or with `-- --username <name>` that User's. It asks for the new password twice and signs out every browser of that User's. Registered passkeys keep working:

```bash
# Docker
docker compose exec api npm run reset-password

# npm run dev / npm start (from the repo root, after npm run build -w server)
npm run reset-password -w server

# Another User's
docker compose exec api npm run reset-password -- --username bea
```

To pass the password without a prompt (for a script), pipe it in on one line: `echo 'new password' | docker compose exec -T api npm run reset-password`.

### Security defaults

- The API binds to `127.0.0.1` and only accepts browser requests from `http://localhost:3000` by default — nothing else on your network can reach it out of the box.
- The portfolio and AI endpoints require a shared secret and a User: the web app's signed-in one, or an API Token's (see [Signing in](#signing-in)). If you don't set `API_KEY` yourself, the API generates one on first run and saves it to `data/.api-key`; the bundled web app reads that file automatically, so local dev stays zero-config.
- The web app only serves pages and proxies `/api` calls for a signed-in browser (see [Signing in](#signing-in)); it adds the API key to a proxied call only then, so the key never reaches the browser. The Settings modal (gear icon in the top bar) sits behind the same secret, and only an Admin can change the server's Settings, including the LLM Provider and its keys. Saved keys are write-only: the UI shows only their last 4 characters.
- Serve the web app over HTTPS (for example behind your own reverse proxy, which should set `X-Forwarded-Proto: https`) whenever it is reachable beyond your own machine, so the password and the session cookie never cross the network in clear text. The cookie is marked `Secure` when the request came in over HTTPS.
- To expose this beyond your own machine, set `API_HOST=0.0.0.0`, `API_KEY=<a-strong-secret>` (on both the api and web processes), and `WEB_ORIGIN=<your actual origin>` explicitly. Don't do this without also keeping dependencies patched — see [Known limitations](#known-limitations) below.
- The `/api/ai` rate limit (10 req/min) keys on `req.ip`. Calls made through the bundled web proxy all arrive from that proxy's own address, so by default every caller sharing it shares one bucket. If you're serving more than one real user through it, set `TRUST_PROXY=1` on the api process **only if** you also run your own reverse proxy in front of the web service that sets `X-Forwarded-For` from the real client and doesn't let visitors set it themselves — otherwise a caller can forge that header to dodge the limit. The same goes for Open sign-up's limit of 5 accounts an hour per client address (see [Signing in](#signing-in)).

<br/>

## 🐳 Docker

```bash
docker compose up --build
```

Then open **http://localhost:3000**; the Setup Wizard works the same as above. Portfolio data and the Settings you save persist in the `terminal-data` volume (SQLite, WAL mode), and so do plugins' own files, under `plugins/<id>` in it (see [`DATA_DIR`](#env-only-settings)). Back up that volume to back up everything, plugin data included. Variables listed in `docker-compose.yml` are passed to the api container from your shell or a `.env` file next to it, and a non-empty one overrides the matching Setting (see [Configuring with environment variables](#configuring-with-environment-variables-advanced)). Ports are published on `127.0.0.1` only by default; see [Security defaults](#security-defaults) to expose it deliberately.

There are two images:

- **Batteries-included** (`docker compose up --build`, above, the default): the app with every first-party [plugin](#-plugins) installed and switched off, apart from the example plugin. Today that's the paper broker, tastytrade and Robinhood. The example plugin is left out because it is the reference for plugin authors, not something to use; to try it, run from source (see [Try the example plugin](#try-the-example-plugin)). Open **the Plugins page** and switch a plugin on. Its routes and AI tools work from the next request and its widgets appear from the next page load, with no rebuild or restart. The plugins come from `eldorado.batteries.json`, and each starts switched off.
- **Stock**: the same app with no plugins. Build and start it with:

  ```bash
  PLUGIN_SET=none docker compose up -d --build
  ```

Either one can also include plugins from npm, such as a paid plugin you bought: see [Add a plugin from npm](#add-a-plugin-from-npm).

Both images use the same `terminal-data` volume, so your data and settings carry over when you switch between them. Either variant builds the same `el-dorado-api` and `el-dorado-web` images, so building one replaces the other.

### HTTPS on a tailnet with `tailscale serve`

Passkeys need HTTPS (or `localhost`) and a domain name, not an IP address, so opening El Dorado at `http://100.x.y.z:3000` from another device means signing in with the password. If the machine running El Dorado is on a [Tailscale](https://tailscale.com) tailnet, `tailscale serve` gives it an HTTPS address with a real certificate that only your tailnet can reach, and the ports can stay published on `127.0.0.1`:

1. Open El Dorado once at the address you use now, in the browser that has your layout, and sign in. That copies your workspace to the server ([Updating](#updating)). The HTTPS address is a new origin with an empty browser cache, so if the server has no workspace yet, it shows the default layout there.
2. In the Tailscale admin console, under **DNS**, turn on **MagicDNS** and **HTTPS Certificates**.
3. On the machine running El Dorado, serve the web app over HTTPS:

   ```bash
   tailscale serve --bg 3000
   ```

   It prints the address, `https://<machine>.<tailnet>.ts.net`. `tailscale serve status` shows it again, and `tailscale serve --https=443 off` stops it.
4. Set `WEB_ORIGIN` to that address in the `.env` next to `docker-compose.yml`, and restart the api so it takes effect:

   ```bash
   echo 'WEB_ORIGIN=https://<machine>.<tailnet>.ts.net' >> .env
   docker compose up -d
   ```

5. Open `https://<machine>.<tailnet>.ts.net`, sign in, and register a passkey (Settings › Passkeys), once on each device you use.

The api derives the passkeys' relying party from `WEB_ORIGIN`: its host name is the relying party ID, and a passkey answer from any other origin is refused. So a passkey registered at the tailnet address works only there, not at `http://localhost:3000`, and changing `WEB_ORIGIN` to another host name means registering your passkeys again (the password keeps working). `tailscale serve` tells the web app the request came over HTTPS (`X-Forwarded-Proto: https`), so the session cookie is marked `Secure`.

`tailscale serve --bg` keeps its configuration in Tailscale's own state, so it comes back after a reboot. Keep the published ports on `127.0.0.1` and point `tailscale serve` at `127.0.0.1` too. Publishing them on the machine's Tailscale IP (`100.x.y.z:3000:3000`) breaks at boot: Docker can start the containers before Tailscale has brought that address up, and then they fail with `cannot assign requested address` and stay down.

#### More than one app on the same machine

The machine has one tailnet name, so each app it serves over HTTPS needs its own port or path at that name. Give each app its own HTTPS port: it works with any app, while a path (`--set-path=/otherapp`) works only for apps built to run under a path prefix, and El Dorado isn't one of them. If port 443 already serves another app, serve El Dorado on another port and include that port in `WEB_ORIGIN`:

```bash
sudo tailscale serve --bg --https=3443 http://127.0.0.1:3000
echo 'WEB_ORIGIN=https://<machine>.<tailnet>.ts.net:3443' >> .env
docker compose up -d
```

To add the next app, publish it on `127.0.0.1:<port>` and serve it on a free HTTPS port with `sudo tailscale serve --bg --https=<https-port> http://127.0.0.1:<port>`. `tailscale serve status` lists what each port serves, `sudo tailscale serve --https=<https-port> off` removes one, and `sudo tailscale serve reset` removes them all. Without `sudo tailscale set --operator=$USER` once, changing the configuration needs `sudo`.

The relying party ID is the host name alone, so a passkey registered at `https://<machine>.<tailnet>.ts.net:3443` still works if El Dorado later moves to another port at the same name, once `WEB_ORIGIN` names the new port.

### Updating

After pulling new code, **rebuild** the images. Restarting the containers (`docker compose restart`, or `up -d` without `--build`) keeps running the old code:

```bash
git pull
docker compose up -d --build
```

To check which commit is running:

- `curl http://localhost:4000/api/version` returns `{"sha":"<commit>","builtAt":"<build time>"}`. The API also logs the SHA in its startup line (`docker compose logs api`).
- The web UI shows its own short SHA at the right end of the top bar; hover it for both build times. If the web and API images were built from different commits, it turns red and shows both SHAs.
- Compare the SHA with `git rev-parse HEAD`. If they differ, rebuild.

**Scripts that call the API with `API_KEY` alone need an API Token.** The release before this one let a call with only `X-Api-Key` act as the first Admin, and logged a deprecation warning when one did. Now such a call is refused with 401 on every route that holds a User's data ([ADR-0021](docs/adr/0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md)). Before upgrading, sign in as the User whose data the script reads (the first Admin, for a script written before Users), make an API Token in **Settings › Profile › API Tokens** (**Read-only** if it only reads), and send it instead of the key: `curl -H "Authorization: Bearer $TOKEN" http://localhost:4000/api/portfolios`. A script that reads only market data, `/api/status` or `/api/version` needs no change. The web app needs none either.

**Your workspace now lives on the server.** Your widgets, layout, watchlist and active symbol are kept in `DATA_DIR/terminal.db`, so every browser and every address (localhost, a Tailscale IP, a MagicDNS name) shows the same workspace after you sign in ([ADR-0017](docs/adr/0017-the-workspace-is-kept-on-the-server-and-localstorage-only-caches-it.md)). Before this, each address kept its own copy in the browser. After upgrading, **open El Dorado first at the address that has your real layout**: the first browser with a saved workspace seeds the server's copy, and every other browser then takes that one. A browser that only ever had the default layout never seeds it. If a browser's own layout is replaced, it is kept once in that browser; run `localStorage.getItem("eldorado-workspace-before-sync")` in its console to see it.

The build reads the SHA from `.git`. If that isn't available (a git worktree, whose `.git` is a pointer outside the build context, or a source tarball), pass it in: `GIT_SHA=$(git rev-parse HEAD) docker compose up -d --build`. Without either, and in a plain `npm run dev`, the SHA is `dev`.

<br/>

## 🧩 Plugins

A plugin is an npm package that adds widgets, AI tools and API routes without touching core files ([ADR-0008](docs/adr/0008-paid-plugins-sell-hosted-apis-through-build-time-npm-plugins-with-no-licensing-code-in-core.md)). Plugins are listed in `eldorado.config.json` at the repo root:

```json
{ "plugins": ["@crimsoncowlabs/el-dorado-plugin-example"] }
```

The list is empty by default, and with no plugins the app behaves exactly as it does without the feature. The API server reads the list at start-up. The web app reads it at build time, because Next.js compiles the UI ahead of time: `npm run dev` and `npm run build` regenerate `web/generated/webPlugins.ts` first (it's gitignored), so **restart `dev` or rebuild after changing the list**. In Docker, add a plugin [this way](#add-a-plugin-from-npm) instead. Set `ELDORADO_CONFIG` to read the config from another path.

A listed plugin can be switched off and on without a restart on the **Plugins page** ([ADR-0010](docs/adr/0010-first-run-setup-stores-settings-in-sqlite-with-env-overrides-and-one-account-license-key.md)), at `/settings/plugins`: open it with **Manage plugins →** in Settings, or the **Plugins** command in the Command Palette (Ctrl/Cmd+K). It lists the License Key, the order of Market Data Sources and each plugin with a status dot, and each one has its own link, such as `/settings/plugins/tastytrade`. A plugin's switch is saved with its settings by its panel's one Save, together or not at all; its Trade Grant, after a confirmation, applies at once; the License Key and the Market Data Sources each have their own Save. A switched-off plugin's routes answer 404 and the AI assistant isn't offered its tools from the next request; its widgets leave the add-widget menu, and any already in the workspace show a "this add-on is disabled" placeholder, from the next page load. A plain package name in the list starts the plugin switched on; an entry like `{ "name": "@crimsoncowlabs/el-dorado-plugin-example", "enabled": false }` starts it switched off. What you choose on the Plugins page overrides the list, and an `ELDORADO_PLUGIN_<ID>_ENABLED=true|false` env var (e.g. `ELDORADO_PLUGIN_EXAMPLE_ENABLED`) overrides both.

A paid plugin's premium features call its hosted API with your **License Key**, which you paste on the **Plugins page**. One key covers every plugin on your account. It's write-only: Settings shows only its last 4 characters, and you can replace or clear it. A saved key is used from the next request, with no restart, and it never reaches the browser. The `ELDORADO_LICENSE_KEY` env var overrides it and shows as "set by environment". Without a key, only the panels that need it stop working; free features are unaffected.

### Try the example plugin

`plugins/example` adds a "Market Proverb" widget (menu: **EXAMPLE PROVERB**) that calls its own route, `GET /api/plugins/example/proverb`, a **Proverbs** page at `/p/example` with a view per topic and one, `/p/example/closes/SPY`, that reads SPY's whole daily history through `dailyPriceBars` and says what it closed at 1, 5 and 10 years ago (Plugin API 2.12.0), a start-up count kept in its data directory, `DATA_DIR/plugins/example/starts.json`, which the Proverbs page shows and `GET /api/plugins/example/starts` serves, so you can see it outlast a restart and switching the plugin off and on (Plugin API 2.12.0), an AI tool, `example_market_proverb`, and an Indicator, **Momentum (example)**: each bar's close less the close 10 bars before, in a pane of its own, which a chart's **Indicators** dialog lists while the plugin is switched on and not once it is switched off (Plugin API 2.12.0), and a Chart Overlay, **Proverbs (example)**: a proverb marked on the first day of each of the last twelve months, which a chart's **Overlays** menu lists while the plugin is switched on (Plugin API 2.12.0). It's the reference for plugin authors, so it isn't in the Docker images: try it from source, where it's already installed as a workspace package. To enable it, set `eldorado.config.json` to the JSON above, then run `npm run dev` (or `npm run build && npm start`). Ask the AI assistant for "a market proverb about risk" to see the tool called and recorded in the Audit Log. Switch it off on the **Plugins page** to see its route answer 404 and the tool disappear, or set the list back to `[]` to remove it from the build. Its **Proverb topic** setting, under its heading on the Plugins page, picks the topic when you don't ask for one; change it and the next proverb follows it, with no restart. `ELDORADO_PLUGIN_EXAMPLE_TOPIC=risk` overrides it. Its **Sign proverbs** switch signs the AI tool's proverbs with its **Signature**, which is required only while signing is on: switch signing on with no signature saved and the plugin shows **needs setup** (Plugin API 2.4.0). Its widget's proverbs come from a stand-in hosted API (`plugins/example/hostedApiStub.js`; run `node plugins/example/hostedApiStub.js` for the env vars that point the plugin at it), and the plugin declares that stub's `/status` as its `statusPath`, so its heading on the Plugins page shows a status and a **Check** button. It also registers a demo Market Data Source that serves quotes, Price Bars and option chains (with greeks) for the made-up symbol `OTDEMO` (a price wobbling around 100): add `OTDEMO` to a watchlist, a chart or the option chain widget (which labels its chain real-time, from `example`) to see it, served ahead of the built-in sources, which still serve every real symbol. Switch the plugin off and `OTDEMO` is no longer served by it.

### Use tastytrade for market data and your accounts

`plugins/tastytrade` (free, MIT) streams live quotes, Price Bars and option chains with greeks from your own tastytrade account over tastytrade's DXLink feed, and links your tastytrade accounts as Linked Portfolios. It is in the batteries-included image, switched off; from source, list `{ "name": "@crimsoncowlabs/el-dorado-plugin-tastytrade" }` in `eldorado.config.json`. It needs Node 22 or later (for the built-in WebSocket) and no other packages.

1. On [my.tastytrade.com](https://my.tastytrade.com), under **Manage › My Profile › API › OAuth Applications**, create an OAuth client with the `read`, `trade` and `openid` scopes (`trade` is for orders). Save its client secret: it's shown once. Your login needs two-factor authentication turned on.
2. Click **Manage** next to it, then **Create Grant**, and copy the refresh token. It doesn't expire.
3. In **Settings › tastytrade** (the tastytrade row in the Settings board's Personal group, at `/settings/brokers/tastytrade`), paste them as the tastytrade **Production client secret** and **Production refresh token**, save, and click **Check**. They are yours alone: each User of the app signs in to their own tastytrade there, and no other User sees or uses them. The first Admin's production credentials also serve the app's tastytrade quotes, Price Bars and option chains, which every User shares. It reports your accounts and whether your quote feed is real-time or delayed, or why it failed, with tastytrade's own error code (and, except for the token call, its message) and a hint, such as rejected credentials, no customer record, or the wrong environment. Sandbox credentials come from a separate OAuth app on the [sandbox](https://developer.tastytrade.com/docs/sandbox); they are for sandbox accounts, and quotes always come from production, because the sandbox has no usable market data.
4. An Admin switches the plugin on, on the **Plugins page**. Quotes, Price Bars and option chains for US stocks and ETFs then come from tastytrade first, and everything else (indices, crypto, FX, futures, and anything tastytrade doesn't answer in time) from the built-in sources.

- **Charts** get regular-hours Price Bars at 5 minutes, 1 hour and 1 day from DXLink Candle events. Each request subscribes, waits for the history to arrive, answers and unsubscribes, within the app's 5-second limit; a history that doesn't arrive in time, or that tastytrade cuts short, goes to the built-in sources. In practice a Candle request reaches back about 8,000 bars (about 30 years of daily bars), which covers every chart window, though a full daily history of an older stock comes from the built-in sources; this is a community report we haven't verified live.
- **Accounts.** The **Order Environment** setting (Sandbox by default, or Production) decides which environment's accounts you can link, each read with that environment's own credentials. In the Portfolio widget, **LINK ACCOUNT** lists them under tastytrade; linking one makes a Linked Portfolio with tastytrade's balances and positions (with tastytrade's marks, used while there's no live quote) and imports the last 365 days of fills from its trade transactions, with **import older history** going 365 days further back each time. A Linked Portfolio stays in the environment it was linked in, even if you change the setting later. While the plugin is on, tastytrade's account streamer keeps its positions, balances and fills live (positions and balances are read again every minute, which refreshes the marks). This has been built from tastytrade's documentation and tested against recorded-style responses, not yet against a live sandbox account.
- **Orders.** With a tastytrade Linked Portfolio picked, the order ticket previews an order through tastytrade's dry-run (the change in buying power, the estimated fees and tastytrade's warnings) and places it; single-leg stock and option orders and option orders of 2 to 4 Legs at a net debit or credit, market, limit, stop or stop-limit, day or GTC. The open-orders widget lists today's orders still working (and older GTC ones), including ones placed outside El Dorado, and replaces or cancels them; tastytrade replaces only an order's price, type and time-in-force, so a replacement keeps its Legs. Each order carries its Client Order ID as tastytrade's `external-identifier`: tastytrade doesn't refuse a repeated order, so before every send the plugin looks the id up and answers the order it finds instead of sending it again. The ticket doesn't say whether a Leg opens or closes, so the plugin decides from the account's positions (a sell of shares you hold closes them; one of more than you hold opens a short, which tastytrade's dry-run may refuse). Option Legs are named by their OCC symbol, so only standard option roots work. Linked orders (OCO, OTO, OTOCO), futures and crypto aren't supported. Fills import into the Linked Portfolio as above. Every order call sends tastytrade's order API version (`Accept-Version: 20261012`). **Orders have been built from tastytrade's documentation and tested against recorded-style responses, not yet against a live sandbox account**: try them in the sandbox first (the Order Environment is Sandbox by default).
- **Option chains** take their expirations and strikes from tastytrade's option-chain endpoint, and bid/ask, delta, gamma, theta, vega and implied volatility from DXLink for the 40 strikes nearest the stock's price, which are the strikes the chain shows. Any greek that hasn't arrived within about 4 seconds is left out (delta is then worked out by the app).

The credentials and the 15-minute access tokens made from them stay on the API server; the browser only sees whether each one is set. Everything runs over one DXLink session. The plugin subscribes only to what the app has asked for: at most 500 stocks and 1,000 option contracts at a time, each dropped after 5 minutes without a request, and at most 50 Candle subscriptions at once (tastytrade allows 100), each held only while its request runs, because tastytrade's API terms forbid collecting large slices of the market. Facts about tastytrade's API, with links, are in [docs/research/tastytrade-api.md](docs/research/tastytrade-api.md).

A read-only check script for maintainers, `plugins/tastytrade/probe/cli.js` (#35), runs the live market-data checks on production and the extended-hours order checks on the sandbox, with the first Admin's tastytrade credentials from Settings › tastytrade; [docs/research/tastytrade-api.md](docs/research/tastytrade-api.md#the-check-script-35) says how to set it up, run each mode (through `probe/docker-run.sh` when El Dorado runs in Docker) and schedule it.

### Use Robinhood for market data and your accounts

`plugins/robinhood` (free, MIT) links your Robinhood accounts as Linked Portfolios, places orders for stocks and single options (no spreads), and serves quotes, Price Bars and option chains. It uses only Robinhood's official [Agentic Trading MCP server](https://robinhood.com/us/en/support/articles/agentic-trading-overview/#ConnectyourAIagent), and El Dorado never sees your Robinhood password. It is in the batteries-included image, switched off; from source, list `{ "name": "@crimsoncowlabs/el-dorado-plugin-robinhood" }` in `eldorado.config.json`.

**Know this before you connect:**

- **It is your own agreement and your own risk.** You connect under your own [Robinhood Customer Agreement](https://cdn.robinhood.com/assets/robinhood/legal/Robinhood-Customer-Agreement.pdf), and you bear the risk of every trade El Dorado places for you. There is no Robinhood sandbox: **every order is real money**.
- **Only the MCP account can trade.** It is a separate account (Robinhood also calls it an agentic account) that Robinhood asks you to open while you sign in. El Dorado can view your other accounts, and refuses any order in them.
- **Robinhood may ask you to approve an order in its app before it is placed.** Until you do, El Dorado shows the order as waiting for your approval, not as placed.
- **It hasn't been proven live yet.** Signing in and reading were tried once against the real Robinhood, with a separate check script. The plugin itself, and above all its orders, has been tested only against a fake of Robinhood built from what that run recorded. The live check is [#135](https://github.com/CrimsonCowLabs/el-dorado/issues/135). Until it is done, start with an order you can afford to get wrong, and compare it with the Robinhood app.

To set it up:

1. An Admin switches the plugin on, on the **Plugins page**.
2. Open El Dorado at **http://localhost:3000** (or its own port). Robinhood's sign-in comes back only to `http://localhost`, so a LAN address, a Tailscale name or `127.0.0.1` won't do.

   If El Dorado runs on another machine, run this on the computer you're using, leave it running while you sign in, and open http://localhost:3000 there:

   ```bash
   ssh -L 3000:localhost:3000 you@that-machine
   ```

   If port 3000 is taken on your computer, use `ssh -L 3001:localhost:3000 you@that-machine` and http://localhost:3001. You need the tunnel only to sign in: afterwards, use El Dorado at its usual address.
3. Sign in to El Dorado there, open **Settings › Robinhood** (`/settings/brokers/robinhood`) and press **Sign in with Robinhood**. Allow El Dorado, which Robinhood may call "Robinhood Trading", and open the MCP account if you're asked to. You have ten minutes.
4. Press **Check**. It says how many accounts it reaches and whether one is the MCP account.
5. In the Portfolio widget, **LINK ACCOUNT** lists your accounts under Robinhood. To trade, link the MCP account.

What you get:

- **Accounts.** Each User signs in to their own Robinhood, and no other User sees their accounts. A linked account shows Robinhood's balances and positions and imports its stock and option fills.
- **Market data.** Quotes, Price Bars (the overnight session included) and option chains for US stocks and ETFs come from **the first Admin's** sign-in, and every User of the server shares them. Whatever Robinhood doesn't answer in time comes from the next source. **Whether its quotes are real-time or delayed isn't confirmed**, so look at the price in Robinhood before you trade on it. No live call has shown its greeks either.
- **Stock and ETF orders.** Market, limit, stop and stop-limit, in whole shares, for the day or good-til-cancelled. A limit order can also work in extended hours, which at Robinhood run from **7:00 AM** to 8:00 PM ET, although El Dorado's early session starts at 4:00: before 7:00 the order waits.
- **Option orders**, for any number of one contract at a time (one strike, one expiration, calls or puts), in regular hours, if your MCP account has options level 2 or above. You can buy to open, sell what you hold, and buy back what you're short. Market and stop orders are for the day only, and a stop order only sells. The Order Preview says whether the order opens or closes and, if it has a limit price, the most it can cost before fees. With no limit price it can fill at any price.

What it doesn't do:

- **No short sales, and no selling options to open**, covered calls and cash-secured puts included. It also won't sell an option on a stock you are short other options on, since that could leave them uncovered.
- **No spreads** or other orders of several Legs, no fractional shares, no index options, and **no orders in the overnight session**.
- **No replacing an order.** Cancel it and place a new one.

Two things to watch:

- **If El Dorado can't tell whether an order was placed, don't preview it afresh.** Robinhood may have it already, and a new preview makes a new order, so you could buy twice. Do one of these instead:
  - Press **PLACE** again on the same order in the ticket, unchanged, within the hour. It goes with the same id, which Robinhood says it takes for the same order.
  - If **PLACE** is grey or refused, or you've reloaded the page, look in the **Robinhood app**, at your order history and your positions. El Dorado's open-orders widget isn't enough: it lists only orders still working, so one that has filled isn't there. Preview the order again only once you're sure Robinhood doesn't have it, even if the ticket tells you to preview it again.
- **An option order with a stop always shows a warning.** Robinhood's documentation contradicts itself on whether the stop is the option's price or the stock's. El Dorado sends the option's price, so the order may not trigger when you expect.

**Signing out** (the **Sign out** button in the same Setup steps; press **Setup complete — show steps** if they're folded away) only makes this server forget your sign-in. Disconnect the agent at Robinhood as well, to end it there. We don't know yet where Robinhood keeps that setting: look for El Dorado or "Robinhood Trading", or ask its support. If the first Admin signs out, every User loses Robinhood's market data, and the other sources take over. Orders already placed stay: cancel them first if you don't want them.

**If several Users share your server**, read [ADR-0026](docs/adr/0026-robinhood-is-reached-only-through-its-official-agentic-trading-mcp-server.md) first. It holds our reading of Robinhood's terms, which Robinhood hasn't confirmed and which isn't legal advice. Robinhood's agreement allows this connection "solely for your own personal use", and the first Admin's market data reaches every User, so an Admin who shares a server takes that on under their own agreement. A User who signs in on someone else's server leaves their Robinhood sign-in stored there: do it only on a server you trust. Robinhood can also end the connection at any time.

Sign-ins and the access tokens made from them stay on the API server; the browser sees only whether you're signed in. Facts about Robinhood's server, and the maintainers' check script, are in [docs/research/robinhood-mcp.md](docs/research/robinhood-mcp.md).

### Writing a plugin

A plugin's `package.json` declares an id and the Plugin API major version it targets, and exports a server entry and/or a web entry:

```json
{
  "name": "el-dorado-plugin-foo",
  "type": "module",
  "eldorado": { "id": "foo", "pluginApi": 2 },
  "exports": { "./server": "./server.js", "./web": "./web.js" }
}
```

- **`./server`** default-exports `(api) => void | Promise<void>`. `api.registerAiTool({ def, run })` adds an AI tool after the built-ins. `api.registerRouter(router)` mounts one Express router at `/api/plugins/<id>`, behind the same check as the other non-public routes: a call reaches it through the web app as the signed-in User, or with a User's API Token, never with `API_KEY` alone. Server entries are imported by Node as-is, so ship JavaScript.
- **Plugin Settings** (Plugin API 1.1.0). While its entry runs, a server entry declares a setting with `api.registerSetting({ key, label, description, type, options, default })`. `type` is `"text"`, `"secret"`, `"select"` (with `options`, each a string or `{ value, label }`) or `"boolean"`. `key` is lower-case letters, digits and `_`, and `enabled` is reserved for the on/off switch. The Plugins page draws the field under the plugin's heading; a plugin can't supply its own settings UI. `api.getSetting(key)` returns the current value as a string (`"true"`/`"false"` for a boolean), or `undefined` if nothing is set and there's no default. It reads the value fresh on every call, so call it when you need the value, not once at start-up, and a change applies with no restart. The value is stored as `plugin.<id>.<key>`. The env var `ELDORADO_PLUGIN_<ID>_<KEY>` (upper-cased, other characters as `_`) overrides it and shows as "set by environment". A `secret` is write-only, like the core API keys: Settings shows only whether it is set and its last 4 characters. A plugin's settings are the server's, which only an Admin sets, on the Plugins page.
- **Per-user settings** (Plugin API 2.6.0, [ADR-0021](docs/adr/0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md), #65). Add `perUser: true` to a setting each User has their own value of, such as a Broker's credentials: each User saves theirs in your plugin's own row in the Settings board's Personal group (**Settings ›** *your plugin's name*, at `/settings/brokers/<plugin id>`), and sees only their own. The core calls your Broker, connection check, AI tools and router for one User at a time, and `api.getSetting(key)` then reads that User's value; `api.actingUserId()` says who they are, so you can keep each User's sessions and tokens apart. The User stays with the promises and timers a call starts, but for work you do later on your own, read a User's value with `api.getSetting(key, { userId })`, or the first Admin's, for the server's own use such as a Market Data Source, with `api.getSetting(key, { server: true })`. Outside any User's call, a per-user setting is its default. Its env var is the first Admin's value only. A plugin with a per-user setting is checked with each User's own: any User presses **Check** in that row, and the answer, like a `reportConnectionStatus` made while the core calls your plugin for a User, is theirs. An AI tool's `run(args, context)` gets `context.userId`. When a plugin first declares a setting per-user, its value saved before then becomes the first Admin's. A core before 2.6.0 ignores `perUser` and has no `actingUserId`, so call it as `api.actingUserId?.()`.
- **Signing in through your own routes** (Plugin API 2.8.0, [ADR-0026](docs/adr/0026-robinhood-is-reached-only-through-its-official-agentic-trading-mcp-server.md), #124), for a service with an OAuth sign-in. Three pieces, none of which knows OAuth; `plugins/robinhood/signIn.js` uses them all. Add `managed: true` to a setting your plugin saves itself, such as a sign-in's refresh token: its field only says whether it is set, nobody can type or clear it, and your plugin saves it with `api.setSetting(key, value, options?)` (`""` clears it), for the same User `getSetting` would read. `setSetting` throws for a setting that isn't `managed`, or one set by environment. Give a setup step an `action: { label, path }` to show a button: pressing it POSTs `{ "origin": "http://localhost:3000" }` (where the browser has El Dorado open) to `path` on your router as the signed-in User, and your route answers `{ "url": "https://..." }` to open that page, `{}` for nothing to open, or an error status with `{ "error": "..." }` to show. Take only a JSON body, so another page can't press it. Have the service send the browser back to `<origin>/callback` with a `state` of `<your plugin id>.<random value>`: the web app hands that request to `GET /callback` on your router, for the User signed in there. Tie the `state` to the User who started, use it once, and answer an HTML page, since a redirect isn't passed on. A core before 2.8.0 has no `setSetting`.
- **When a User is deleted** (Plugin API 2.7.0, #67). An Admin can delete a User. If your plugin keeps something for each User (a session, its timers and sockets), call `api.onUserRemoved((userId) => ...)` while your entry runs: it is called once that User's data and per-user settings are gone, so close and forget what you kept for them. A core before 2.7.0 has no `onUserRemoved`, so call it as `api.onUserRemoved?.(listener)`.
- **A data directory** (Plugin API 2.12.0, #150). `api.dataDir()` returns the absolute path of your plugin's own Plugin data directory, `DATA_DIR/plugins/<id>`, for files it keeps between restarts: open your own files or SQLite database there. The first call makes the directory; later calls return the same path, and a plugin that never calls it gets none. Each plugin gets only its own, from its id. It is per plugin, not per User: if you keep a User's own data there, keep each User's apart yourself, for example by `api.actingUserId()`. El Dorado never deletes or clears it, so it lasts through restarts, upgrades, switching the plugin off and on, and removing it from the `plugins` config; backing up `DATA_DIR` backs it up.
- **Required settings** (Plugin API 2.4.0, #40). Add `required: true` to a setting your plugin can't work without, or `required: { when: { setting, is } }` when it is needed only while another of your settings has one of some values (`is` is a value or a list of them). That other setting must be a `select` (`is` naming its option values) or a `boolean` (`"true"` or `"false"`), declared before this one, or your plugin fails to load with a line saying why. A setting counts as set when it has a value from env, stored or its `default`; a `secret` has no default. While your plugin is switched on and a setting required right now is unset, its status dot on the Plugins page says **needs setup**, ahead of any connection or hosted-API status, and the field carries a "required" tag in the same colour. A core older than 2.4.0 ignores `required`, so your plugin still loads there.
- **Help links** (Plugin API 2.4.0, #41). Add `helpUrl` to a setting to point at a page about it, such as where its credential comes from: the Plugins page shows it as **Learn more ↗** at the bottom of the setting's ⓘ popover. It must be an `https:` URL, or your plugin fails to load with a line saying why. Your package.json's standard `homepage`, when it is an `https:` URL, shows as **Docs ↗** beside your plugin's name. Both open in a new tab. A `description` stays plain text: a URL in it isn't made a link. A core older than 2.4.0 ignores `helpUrl`.
- **Setup steps** (Plugin API 2.4.0, #42). Call `api.registerSetupSteps([...])` once while your entry runs to give the Plugins page a short numbered checklist, shown at the top of your plugin's pane whether it is on or off. Each step has `text` (one plain sentence) and optionally a `url` (an `https:` page, shown as **Open ↗**). A step with `settings: ["key", ...]` ticks itself once those settings are set, skipping any whose `required.when` is false right now; one with `connected: true` ticks while your connection check's last answer (or your last `reportConnectionStatus`) is connected; one with neither is just a note and never ticks. Once every step that can tick has, the guide collapses to "Setup complete — show steps". A second call, a step with both `settings` and `connected`, a setting you didn't register, `connected` without a connection check, a non-`https:` `url`, empty `text`, or an `action` (below) that is malformed or has no router to take it fails your plugin with a line saying why. A core older than 2.4.0 has no `registerSetupSteps`, so call it as `api.registerSetupSteps?.(steps)` to still load there.

```js
export default function register(api) {
  api.registerSetting({ key: "region", label: "Region", type: "select", options: ["us", "eu"], default: "us" });
  api.registerSetting({
    key: "eu_token",
    label: "EU token",
    type: "secret",
    required: { when: { setting: "region", is: "eu" } },
    helpUrl: "https://example.com/docs/eu-tokens",
  });
  api.registerSetupSteps?.([
    { text: "Create an EU account.", url: "https://example.com/docs/eu-sign-up" },
    { text: "Paste your EU token here and save.", settings: ["eu_token"] },
  ]);
  api.registerAiTool({ def: { /* ... */ }, run: async () => ({ region: api.getSetting("region") }) });
}
```

- **Hosted API and `statusPath`.** `api.hostedApiClient(baseUrl)` returns a client whose `get(path)` calls your hosted API at `baseUrl + path` with the License Key attached as a bearer token. The key never reaches the browser. A 2xx is cached for a few hours, every cached path of your plugin is purged as soon as the hosted API answers 401 or 403, and `get` never throws: it returns `{ ok: true, data, deprecated }` or `{ ok: false, reason, deprecated }`, where `reason` is `"missing-key"`, `"invalid-key"`, `"rate-limited"` or `"unreachable"`; when your hosted API did answer, a failure also carries its HTTP `status` (Plugin API 2.3.0). To write, call `send(method, path, body?)` (Plugin API 2.3.0, #39) with `"POST"`, `"PUT"`, `"PATCH"` or `"DELETE"`: the body goes as JSON, the answer comes back in the same shape (a 2xx with no body is `data: null`), a write is never cached, and every write clears your plugin's cached reads, so a `get` right after it asks your hosted API again. Use `status` to tell a refusal you sent on purpose, such as a 409 or 422, from an outage. A purge also removes the copies in the persisted cache (`data/cache.db`), so a purged read never comes back after a restart. A paid plugin can also declare a **`statusPath`** (Plugin API 1.1.0) while its entry runs: `api.hostedApiClient(baseUrl, { statusPath: "/status" })`. That path should answer 2xx when the License Key covers your plugin and 401 or 403 when it doesn't. The Plugins page then shows the plugin's status as your hosted API reported it: **active** (2xx), **not included in your license** (401/403), **unreachable** (no answer, a timeout or an error), **rate limited** (429), **not checked yet**, or **no License Key set**. Every answer your hosted API gives that client updates it (an answer served from the cache doesn't, and nor do your plugin's other clients), and a **Check** button calls `statusPath` through the proxy, never from the cache, so a plugin bought after a "not included" answer shows active on the next Check. The status is kept in memory, so it is "not checked yet" again after a restart or once the key is replaced. The core only shows what your hosted API said and decides nothing about entitlement. A plugin can declare one `statusPath`; a path that doesn't start with `/` fails the plugin. Plugins without one show no status.

```js
export default function register(api) {
  const hosted = api.hostedApiClient("https://api.foo.example", { statusPath: "/status" });
  api.registerRouter(express.Router().get("/data", async (_req, res) => res.json(await hosted.get("/data"))));
}
```

- **Market Data Sources** (Plugin API 1.2.0). While its entry runs, a server entry can register one source with `api.registerMarketDataSource({ quotes, priceBars, optionChains })`, one function per data kind it serves (`MARKET_DATA_KINDS`); name only the kinds you serve, except `optionChains`, which every source must have (Plugin API 2.12.0, #189): one that serves no chains answers null. While the plugin is switched on, each is asked before the built-in sources (Nasdaq, Yahoo, Stooq, Finnhub, …), which serve whatever it doesn't; throw or take more than 5 seconds and they serve it instead. Each call shows in the provider health stats as `plugin:<id>`. When several plugins serve a kind, the order of the `plugins` config decides which is asked first, until you set another under **Market Data Sources** on the Plugins page; it applies from the next request. A source that names a kind the core doesn't route, or registers twice, fails the plugin. A switched-off plugin's source is never asked. Bulk features (screeners, market movers, the credit-spread universe scan) never ask a plugin.
  - `quotes(symbols)` is asked for every symbol with no fresh cached quote. It resolves to an array of `{ symbol, price, ...optional fields }`: leave a symbol out, or give it no finite `price`, and the built-ins serve it.
  - `priceBars({ symbol, interval, from, to? })` is asked for a chart's Price Bars at `1m`, `5m`, `1h` or `1d` (the core builds 15m, 30m, 4h, weekly and monthly bars from these), with `from` and `to` in UTC epoch seconds. It resolves to `[{ time, open, high, low, close, volume? }]`; an empty array means the built-ins serve it. Its bars are stored like any other Price Bars, so later it is asked only for the range the store is missing.
  - `priceBarSessions: "all"` (Plugin API 1.3.0, optional) declares that `priceBars` can serve extended-hours bars. Such a source is asked for `5m` and `1h` bars with `sessions: "all"` and should answer every Market Session it has (early, core, late, overnight); `1d` bars are always regular hours. A source that doesn't declare it is asked as before and taken to answer regular hours (`core`) only: its answer replaces only the stored core bars, so extended-hours bars another source stored are kept.
  - `optionChains({ symbol, expiry? })` is asked for one expiration's chain (the nearest when `expiry` is left out). It resolves to `{ symbol, underlyingPrice, expirationDates, expiration, calls, puts, delayed? }`, or null to let the next source serve it: another Plugin's, then the free fallbacks, Nasdaq and Yahoo. The option chain widget names the source a chain came from and whether it is delayed: Nasdaq's and Yahoo's always are, and a Plugin's is unless it says `delayed: false`. Each contract has a `strike` and optional prices and greeks (`delta`, `gamma`, `theta`, `vega`, `impliedVolatility` as a fraction); the option chain widget adds delta, gamma, theta, vega and IV columns when the chain carries gamma, theta or vega, and the core works out a missing delta (and a missing `inTheMoney`).

  The example plugin serves all three for the made-up symbol `OTDEMO` only.

```js
export default function register(api) {
  api.registerMarketDataSource({
    quotes: async (symbols) => symbols.filter((s) => myFeed.has(s)).map((s) => ({ symbol: s, price: myFeed.last(s) })),
    optionChains: async () => null, // serves no chains: the next source does
  });
}
```

- **Connection checks** (Plugin API 1.2.0). A plugin that talks to an outside service can register one check while its entry runs, with `api.registerConnectionCheck(async () => ({ ok, message }))`. The Plugins page shows its last answer (not checked yet, connected or failed, in your message's words, which must never contain a secret) and a **Check** button that runs it, whether or not the plugin is switched on. A check that throws or takes over 15 seconds shows as failed. A connection check must be read-only: it may sign in or read the account, but never place, change or cancel anything, nor cost the user anything, because the core also runs it unasked: the Settings board checks a plugin with a per-user setting (a Broker) with each User's own credentials when the page loads, if their last answer is "not checked yet" or over 5 minutes old (#88). The tastytrade plugin's check reports the accounts it can reach and whether its quotes are real-time. A plugin with a check can also report its connection by itself, at any time after its entry has returned, with `api.reportConnectionStatus({ ok, message })` (Plugin API 2.2.0, #33), say the moment it finds its credentials refused: the report replaces the last answer, with the time it was reported, and the Plugins page shows it within a few seconds with no Check pressed. The next Check overwrites it. It counts as the User's the core is calling the plugin for, or (Plugin API 2.10.0, #127) as the one's named by a second argument, as in `getSetting`: `{ server: true }` for the first Admin, whose credentials a Market Data Source uses. A report is kept in memory only, ignored while the plugin is switched off or when the plugin has no check, and a malformed one (no `ok` boolean, or `ok: false` with no message) is ignored and logged once. To try it with no credentials, switch the paper broker on and POST a status to it: `curl -X POST -H 'content-type: application/json' -H "Authorization: Bearer $TOKEN" -d '{"ok":false,"message":"Simulated lost connection."}' http://localhost:4000/api/plugins/paper-broker/connection`, with a Full API Token (see [Signing in](#signing-in)).
- **Brokers** (Plugin API 1.2.0, [ADR-0011](docs/adr/0011-brokers-and-market-data-sources-are-core-plugin-api-contracts-and-the-broker-owns-a-linked-portfolio.md)). While its entry runs, a server entry can register one Broker with `api.registerBroker(broker)`, kept under the plugin's id. A Broker has a `name`, the `limits` it can carry (`maxLegs` from 1 to 4, and some of `BROKER_INSTRUMENT_TYPES`, `BROKER_ORDER_TYPES` and `BROKER_TIME_IN_FORCE`), and every method of the `Broker` contract in `@crimsoncowlabs/el-dorado-plugin-api`: `accounts`, `balances`, `positions`, `fills`, `orders`, `previewOrder`, `placeOrder`, `replaceOrder` and `cancelOrder`. A Broker must treat a repeated `clientOrderId` as the same order. One with a missing method or limits outside those lists fails the plugin. Since Plugin API 2.9.0 (#125) the list of order types may be empty, for a Broker that only shows accounts: the core refuses every order for it, and the order ticket leaves its Linked Portfolios out. Since Plugin API 2.11.0 (#130) a Broker that can't replace an order says `limits.replace: false`, and one that holds an order until the user approves it elsewhere answers `status: "awaiting_approval"` with an `approval` (where, a link, until when): El Dorado then shows it as waiting, never as placed. If the approved order gets a new id, the Broker names the old one as its `approvalId`, on the order and its fills. An Order Preview may carry `notes`, which are shown but need no acknowledgement, unlike its `warnings`. The core's UI and other plugins reach a Broker only through the core, and only while its plugin is switched on. In the Portfolio widget, **LINK ACCOUNT** links one of a Broker's accounts as a Linked Portfolio: its Positions and balances come from the Broker (its last sync is kept while the Broker can't be reached), and its Transactions can't be added, edited or deleted by hand or through an AI Pending Action. Since Plugin API 1.4.0 ([ADR-0013](docs/adr/0013-orders-name-their-market-sessions-in-a-separate-optional-field.md)) an order may carry `sessions`, the exact set of Market Sessions it works in (some of `BROKER_SESSIONS`: `overnight`, `early`, `core`, `late`; left out, `core` only), and a Broker may declare the sets it takes as `limits.sessions`, e.g. `[["core"], ["early", "core", "late"]]`, which must include `["core"]`. The core refuses an order beyond `core` to a Broker that declares no sets, and any such order that isn't a single-leg EQUITY limit order. Since Plugin API 2.5.0 ([ADR-0019](docs/adr/0019-a-portfolio-has-an-account-type-and-a-manual-portfolio-has-a-cash-balance.md), #54) an account from `accounts()` may carry `accountType`, one of `ACCOUNT_TYPES` (`taxable`, `traditional_ira`, `roth_ira`, `401k`, `roth_401k`, `hsa`, `529`, `other`), when the Broker knows what kind of account it is: **LINK ACCOUNT** pre-selects it as the Linked Portfolio's Account Type. Left out, or not one of those, the picker pre-selects a guess from the account's `name` ("Roth IRA" is a Roth IRA, "IRA" a Traditional IRA, "401k" a 401(k), "Roth 401k" a Roth 401(k), "HSA" an HSA, "529" a 529 plan, anything else Taxable), and either way the user confirms or changes it. A core older than 2.5.0 ignores it. `plugins/paper-broker` is the reference Broker: two simulated sandbox accounts with seeded positions, filling limit orders at their limit price during one of the order's Market Sessions (an order placed outside them rests until one begins). It is in the batteries-included image, switched off; to try it from source, list `{ "name": "@crimsoncowlabs/el-dorado-plugin-paper-broker" }` in `eldorado.config.json`.
- **Trading through the core: Trade Grants** (Plugin API 1.2.0, ADR-0011). A plugin that places orders, such as an automation plugin, declares it while its entry runs with `const trading = api.declareTrading()`, and keeps the returned API to use at any time after. It never gets a Broker: `trading.linkedPortfolios()`, `openOrders(portfolioId)`, `previewOrder({ portfolioId, order, replaces? })`, `placeOrder({ portfolioId, clientOrderId, order })`, `replaceOrder({ portfolioId, orderId, clientOrderId, order })` and `cancelOrder({ portfolioId, orderId })` go through the same core order path as your own orders, so they pass the Trading Switch and the Broker's limits, and an order is sent only within 2 minutes of the plugin's own Order Preview of exactly that order, under its Client Order ID. An order whose Order Preview has any warning is never sent by a plugin (`{ ok: false, reason: "preview_warnings", error }`, Plugin API 2.1.0): only a person who has read the warnings can send it. Every order event is in the Audit Log with the plugin's id as its cause. Declaring puts a **Trade Grant** switch in the plugin's own row in each User's Settings board, in its Personal group (**Settings ›** *your plugin's name*, at `/settings/brokers/<plugin id>`, #65), since each User gives their own. It is off by default and separate from the plugin's on/off switch.
 Until you turn it on, and while the plugin is switched off, every call is refused (`{ ok: false, reason: "no_trade_grant" | "plugin_off", error }`). The grant is read on every call, so revoking it stops the plugin's next call. Granting and revoking are in the Audit Log as `trade_grant`. The grant is stored as `plugin.<id>.tradeGrant`, and no env var sets it.
- **`./web`** default-exports `(api) => void`. `api.registerWidget(def)` adds a widget to the add-widget menu after the built-ins. `api.routePath("/x")` returns `/api/plugins/<id>/x`, which the web app proxies to your router with the API key attached.
- **Indicators** (Plugin API 2.12.0, [ADR-0028](docs/adr/0028-the-free-core-chart-matches-a-paid-tradingview-plan-and-paid-plugins-sell-only-hosted-public-data.md), #162). While its entry runs, a server entry adds a chart Indicator with `api.registerIndicator({ id, name, shortName?, description?, placement, parameters, outputs, lookback, calculate })`, as the core adds its own (SMA, EMA, VWAP, RSI, Bollinger Bands, MACD and, since #163, the rest of TradingView's usual set). `placement` is `"price"` to draw over the price or `"pane"` for a pane of its own. Each parameter has a `key`, `label`, `type` (`"integer"` or `"number"`), `default` and optional `min`, `max` and `step`; each output a `key`, `label`, `color` (`#rrggbb`) and optional `kind` (`"line"`, the default, which breaks where it has no value; `"histogram"`, with an optional `negativeColor` below zero; or `"dots"`, as Parabolic SAR draws). Optional `fills` shade the area between two outputs (`{ key, label, from, to, color, negativeColor? }`, in `negativeColor` where `from` is below `to`), as Ichimoku's cloud and the channels are, and an optional `ahead(params)` says how many bars past the last bar its values reach, as Ichimoku's leading spans do (#163). `lookback(params)` says how many bars before a bar its value depends on: the chart loads as many before its first drawn bar as its Indicators' longest lookback, up to 200. `calculate({ bars, params, anchor })` answers each output's values, one per bar (and `ahead` more after the last), or `null` where there is none, and may be async; `anchor` is the index of the Chart Window's first bar, for an Indicator anchored there, as VWAP is. The server runs it, for the chart (which posts it its bars, again on each live tick) and for its own use, so a chart and a Price Alert see the same values. The chart's **Indicators** dialog lists it as `<plugin id>:<id>` while the plugin is switched on; the User adds copies, each with its own parameters, colours and widths, saved with the widget in the Workspace. A definition that isn't the shape, or an id registered twice, fails the plugin with one log line. The example plugin registers Momentum.
- **Chart Overlays** (Plugin API 2.12.0, [ADR-0028](docs/adr/0028-the-free-core-chart-matches-a-paid-tradingview-plan-and-paid-plugins-sell-only-hosted-public-data.md), #164). While its entry runs, a server entry marks events on the chart with `api.registerChartOverlay({ id, name, description?, label, color, events })`, as the core marks its own earnings dates and insider and Congress trades. `label` is the one or two characters drawn in its markers and `color` their colour (`#rrggbb`). `events({ symbol })` answers the symbol's events, at most 1000, and may be async; it runs for the User whose chart asked, so `getSetting` reads their per-user Settings. Each event has either a `date` (a trading day, `"2026-10-29"`) or a `time` (UTC epoch seconds), a `title`, optional `details` lines, and optionally its own `label` and `color`. The chart marks each one at the bar that holds it, at every Bar Interval, with its title and details on hover or tap, and the events of one overlay at one bar share a marker. The chart's **Overlays** menu lists it as `<plugin id>:<id>` while the plugin is switched on; the User turns it on and off per chart widget, saved in the Workspace. A definition that isn't the shape, or an id registered twice, fails the plugin with one log line; an answer that isn't a list of events shows as an error beside its name in the menu. The example plugin registers Proverbs.
- **Tour steps** (Plugin API 1.1.0). A web entry adds a step to the Tour with `api.registerTourStep({ id, target, title, body })`. `target` is a `data-tour="…"` id on an element inside one of your own widgets, so the plugin must also register a widget; `id` must be unique within the plugin. Plugin steps run after the built-in AI chat step and before the closing TopBar step, in the order they were registered. When the target isn't on screen, the step shows as a centered card, and if your plugin has exactly one widget the card offers **Add it now**, which adds it and then points at it. A switched-off plugin's steps are skipped. Enabling a plugin doesn't start the Tour; instead the TopBar's `?` shows a small dot until the user takes the Tour again. The example plugin registers one step, pointing at its widget's ANOTHER button.

```tsx
export default function register(api) {
  api.registerWidget({ type: "foo-table", /* ... */ component: FooTable }); // renders <table data-tour="foo-table-rows">
  api.registerTourStep({ id: "rows", target: "foo-table-rows", title: "Foo", body: "Each row is a foo." });
}
```

- **A page** (Plugin API 2.12.0, [ADR-0027](docs/adr/0027-a-plugin-adds-a-page-through-registerpage-under-its-own-url-prefix.md)). A web entry adds one page with `api.registerPage({ label, component })`. The core serves it at `/p/<plugin id>` and every path below it, behind the sign-in gate (a deep link opened signed out comes back to it after sign-in), and gives it a TopBar tab and a Command Palette command named by `label`, after the built-in pages. Its component gets `path`, the rest of the path split at `/` (`[]` at `/p/<id>`, `["item", "42"]` at `/p/<id>/item/42`), `query`, the URL's query, and three ways to move between its own views that work with links and the back button: `href(to)` and `<Link to>` for links and `navigate(to, { replace? })` in code, where `to` is a path within the page such as `"/item/42?sort=date"`. A second page, an empty label or no component fails the plugin with one log line. While the plugin is switched off, its tab and command are gone and its URL says the plugin is off; a page that throws shows an error in its place, and the TopBar keeps working. Call it as `api.registerPage?.(...)` so the plugin still loads in a core older than 2.12.0.
- **Daily price history** (Plugin API 2.12.0, #147). A web entry reads a symbol's daily Price Bars with `api.dailyPriceBars(symbol, { from? })`: its whole history, or from `from` (a date such as `"2016-03-15"`, or UTC epoch seconds), one bar per trading day keyed to UTC midnight, split-adjusted throughout, out of the core's durable Price Bar store (`GET /api/daily-history/:symbol`); a crypto symbol has only its last year. The first request for a symbol's history fills the store from the providers; later ones are served from it. Calls are queued and sent two at a time, half a second apart, and the server fetches one symbol's history at a time, so a plugin can ask for a whole watchlist at once without crowding out the quotes on screen. It never rejects: it answers `{ status: "ok", bars, asOf, stale }`, `{ status: "no_price_data" }` for a symbol with no prices at all, or `{ status: "unavailable", message }` when the providers failed. Call it as `api.dailyPriceBars?.(...)` so the plugin still loads in a core older than 2.12.0.
- **Testing a server entry** (Plugin API 2.12.0, #152). `fakeServerPluginApi()` from `@crimsoncowlabs/el-dorado-plugin-api/testing` is a fake of the `api` the core hands a server entry, for your plugin's tests: it implements the whole `ServerPluginApi`, keeps everything your entry registers for the test to read back, serves Settings from values the test gives (each User's own for a per-user one), lets the test set the acting User, and gives `dataDir()` a temporary directory that its `cleanup()` removes. It works with any test runner. The first-party plugins' tests all use it; the [Plugin API README](packages/plugin-api/README.md#test-a-server-entry) has an example.

Types and the `PLUGIN_API_VERSION` constant come from `@crimsoncowlabs/el-dorado-plugin-api` (`packages/plugin-api`). The core implements Plugin API **2.12.0**; plugins that declare `"eldorado": { "pluginApi": 2 }` load. 2.0.0 is 1.4.0's surface under the new package name and manifest field (ADR-0015, #12), so a plugin built for 1.x (declaring its manifest under the old field name and importing the old package) is refused until it renames both. 2.1.0 adds the trading refusal `preview_warnings` (#26), 2.2.0 adds `reportConnectionStatus` (#33), 2.3.0 adds hosted-API writes, `send` (#39), 2.4.0 adds required settings, `required` (#40), a setting's `helpUrl` (#41), and `registerSetupSteps` (#42), 2.5.0 adds a Broker account's optional `accountType` (#54), 2.6.0 adds per-user settings, `perUser`, with `actingUserId` and an AI tool's `context` (#65), 2.7.0 adds `onUserRemoved` (#67), 2.8.0 adds `managed` settings with `setSetting`, a setup step's `action`, and the web app's `/callback` (#124), 2.9.0 lets a Broker take no orders (#125), 2.10.0 lets `reportConnectionStatus` name whose connection it is (#127), 2.11.0 adds orders that wait for the user's approval, an Order Preview's `notes`, and `limits.replace` (#130), and 2.12.0 adds `registerPage`, a Plugin page ([ADR-0027](docs/adr/0027-a-plugin-adds-a-page-through-registerpage-under-its-own-url-prefix.md), #146), `dailyPriceBars`, a symbol's full daily history (#147), `dataDir`, a plugin's own data directory (#150), a fake `ServerPluginApi` for a plugin's tests, in `@crimsoncowlabs/el-dorado-plugin-api/testing` (#152), `registerIndicator`, a chart Indicator calculated on the server (#162), and `registerChartOverlay`, events marked on the chart (#164). A plugin that targets another major, that doesn't declare one, that throws while loading, or whose tool name or widget type is already taken is skipped with one log line, and the rest of the app keeps working.

### Plugins in Docker

The stock images contain no `eldorado.config.json` unless you add plugins from npm, so they run with no plugins. The [batteries-included images](#-docker), the default, have every plugin in `plugins/` but the example installed and switched off: the `PLUGIN_SET=batteries` build arg (the default in both Dockerfiles and in `docker-compose.yml`) makes both Dockerfiles install the plugins listed in `eldorado.batteries.json` and use that file as the image's config. A new first-party plugin in `plugins/` must be added to that file, switched off, which `npm run test:scripts` checks, unless it is still being built and that test's `NOT_SHIPPED_YET` names the issue that will ship it. The example plugin is the one plugin that is never added: it is the reference for plugin authors, and the same test fails if it is listed. Each plugin's folder is copied in, leaving out its tests and its `probe` and `testing` folders (a maintainer's check scripts, and the fakes tests use). Nothing else is installed for it, so it may depend only on `@crimsoncowlabs/el-dorado-plugin-api` and `@crimsoncowlabs/el-dorado-market-calendar` (and on `express` and `react` as peer dependencies); the build fails on any other dependency.

#### Add a plugin from npm

1. List it in `eldorado.extra.json`, next to `docker-compose.yml`:

   ```json
   {
     "plugins": [
       { "name": "@crimsoncowlabs/el-dorado-congress-pro", "version": "1.0.0", "enabled": false }
     ]
   }
   ```

   Entries are like those in `eldorado.config.json` (a plain package name starts switched on), plus an optional `version`: an exact version, a range such as `^1.0.0`, or a tag. Without one you get the latest release.

2. Rebuild both images, adding `PLUGIN_SET=none` if you run the stock images:

   ```bash
   docker compose up -d --build
   ```

3. Open **the Plugins page** (**Manage plugins →** in Settings), switch the plugin on if it started off, and Save. For a paid plugin, paste your License Key there too.

The extra plugins are added to whichever plugin set you build, for both the API server and the web app. To update one, change its `version` and rebuild. Docker usually reuses the last install while the list is unchanged, so with a range or no version, run `docker compose build --no-cache` to pick up a newer release. Always build the two images together, as `docker compose` does, or give an exact version; otherwise they could end up with different versions.

A plugin's own dependencies are installed inside it, apart from the app's. Its peer dependencies aren't installed: `express`, `react` and `@crimsoncowlabs/el-dorado-plugin-api` are the app's own copies. A plugin must therefore list anything else it needs, including a dependency's own peers, in its `dependencies`. A plugin for another `pluginApi` major is skipped with one log line (`docker compose logs api`), and the app runs without it. A package or version npm can't find fails the build. So does a `file:` version, since local files aren't copied into the build.

For a private registry, pass your `.npmrc` as a build secret, which isn't kept in the images, in a `docker-compose.override.yml`:

```yaml
services:
  api:
    build: { secrets: [npmrc] }
  web:
    build: { secrets: [npmrc] }
secrets:
  npmrc:
    file: ~/.npmrc
```

<br/>

## 🧱 Tech stack

| Layer | Stack |
|---|---|
| Frontend | Next.js 15 · React 19 · TypeScript · Tailwind CSS 4 · Zustand · TanStack Query |
| Charts | `lightweight-charts` (candles/indicators) · D3 (heatmap treemap) · Recharts (yield curve) |
| Backend | Node.js · Express · TypeScript |
| Database | SQLite (`better-sqlite3`, WAL mode) |
| AI | Anthropic Claude, Ollama (cloud or self-hosted) or Groq (optional) |

<br/>

## 📁 Project structure

```
├── eldorado.config.json # Plugins to load (empty by default; see Plugins)
├── eldorado.batteries.json # Plugins in the batteries-included image (see Docker)
├── eldorado.extra.json # Extra npm plugins for the Docker images (empty by default; see Plugins in Docker)
├── packages/plugin-api/     # @crimsoncowlabs/el-dorado-plugin-api: Plugin API version + types
├── packages/market-calendar/ # @crimsoncowlabs/el-dorado-market-calendar: Market Sessions and options windows
├── packages/settings-catalogue/ # @crimsoncowlabs/el-dorado-settings-catalogue: the Settings board's items, for the board and the server
├── plugins/example/         # Example plugin, the reference for plugin authors (not in the Docker image)
├── plugins/paper-broker/    # Paper broker plugin: the reference Broker (not enabled by default)
├── plugins/tastytrade/      # tastytrade plugin: quotes, Price Bars and option chains over DXLink, and a Broker for your accounts (not enabled by default)
├── plugins/robinhood/       # Robinhood plugin: quotes, Price Bars and option chains, and a Broker for your accounts, through Robinhood's MCP server (not enabled by default)
├── server/                  # Express + TypeScript API
│   └── src/
│       ├── providers/       # nasdaq, tradingview, yahoo, stooq, finnhub, fred, econcalendar, coingecko, binance, kraken, news, senateefd, houseClerk, bargo, …
│       ├── routes/          # market, portfolio, ai, orders, pendingOrders, settings, …
│       ├── cache.ts         # TTL cache with stale-while-revalidate fallback (kept in cache.db)
│       ├── priceBarStore.ts # Price Bar store (price-bars.db)
│       └── db.ts            # SQLite (better-sqlite3, WAL)
└── web/                      # Next.js 15 + React 19 + Tailwind 4
    ├── components/           # TopBar, Sidebar, Workspace, CommandPalette
    ├── components/widgets/   # Chart, Quote, Watchlist, News, Screener, Heatmap, Crypto, Options, Macro, Portfolio, Calendar, AI, OrderTicket, OpenOrders, PendingOrders, CongressTrades, …
    ├── lib/                  # API client, technical indicators
    └── store/                # Zustand store (workspace layout, persisted)
```

Run every test suite with `npm test`: each workspace's Vitest suite plus the Node tests for `scripts/` (`npm run test:scripts`). The tests call no outside services (a few start local servers). `npm run typecheck` typechecks every workspace. `npm run check:plugin-api-tarball` packs the Plugin API package, without publishing it, and checks the tarball's files and that a throwaway plugin typechecks against it. To run one workspace's tests, use `npm run test -w <workspace>`, e.g. `npm run test -w web`. Every workspace must define `test` and `typecheck` scripts. GitHub Actions runs only the workflow that publishes the Plugin API package to npm ([Releasing](packages/plugin-api/README.md#releasing)), never on a branch or a pull request, so `npm test`, `npm run typecheck`, `npm run check:plugin-api-tarball` and `npm run build`, run locally, are the gate every change must pass before it's merged.

<br/>

## 🗺️ Roadmap

Planned work is tracked as [issues on this fork](https://github.com/CrimsonCowLabs/el-dorado/issues). Open today:

- [ ] Overnight Price Bars and extended‑hours quotes from tastytrade ([#4](https://github.com/CrimsonCowLabs/el-dorado/issues/4))
- [ ] Broker time‑in‑force for extended and overnight sessions ([#3](https://github.com/CrimsonCowLabs/el-dorado/issues/3), [#6](https://github.com/CrimsonCowLabs/el-dorado/issues/6))
- [ ] Verifying tastytrade orders, including extended‑session ones, against live accounts ([#1](https://github.com/CrimsonCowLabs/el-dorado/issues/1), [#5](https://github.com/CrimsonCowLabs/el-dorado/issues/5), [#7](https://github.com/CrimsonCowLabs/el-dorado/issues/7))
- [ ] Verifying the Robinhood plugin, orders included, against a live account ([#135](https://github.com/CrimsonCowLabs/el-dorado/issues/135))

Have an idea? [Open an issue](https://github.com/CrimsonCowLabs/el-dorado/issues/new).

<br/>

## 🤝 Contributing

This fork is maintained on its own, and its changes aren't sent upstream. Issues and pull requests go to [CrimsonCowLabs/el-dorado](https://github.com/CrimsonCowLabs/el-dorado):

- Open an [issue](https://github.com/CrimsonCowLabs/el-dorado/issues) first for anything non‑trivial, so the approach is agreed before you invest the time.
- Use the domain terms in [`CONTEXT.md`](CONTEXT.md) (LLM Provider, Linked Portfolio, Price Bar, Market Data Source, …), and record a hard‑to‑reverse decision as an ADR in [`docs/adr/`](docs/adr).
- New features that fit a [plugin](#writing-a-plugin) belong in one rather than in the core.
- No hosted CI checks a pull request, so run `npm test`, `npm run typecheck`, `npm run check:plugin-api-tarball` and `npm run build` before you open a pull request.

<br/>

## Known limitations

- `npm audit` still flags two dependency advisories this project doesn't force-fix: `fast-xml-parser`'s XMLBuilder injection (moderate) doesn't apply here — only `XMLParser` is used, never `XMLBuilder` — and `postcss`'s high-severity issue is bundled inside Next.js itself, only resolved by a Next 16 major upgrade. Both are tracked, neither is silently ignored.
- If you deploy behind a reverse proxy or load balancer, set `API_HOST`/`WEB_ORIGIN` to match, and terminate TLS in front of it — this project doesn't handle HTTPS itself.

<br/>

## ⚖️ Disclaimer

For personal and educational use only. Market data comes from public endpoints and may be delayed, incomplete, or occasionally wrong — **do not use this for real investment decisions**.

This project is not affiliated with, endorsed by, or sponsored by any of the data providers it connects to. It does not host or redistribute data to third parties — it's source code you run yourself, fetching data directly from the provider. Respect the terms of service of the underlying data providers; most free sources are licensed for personal/research use only and prohibit commercial redistribution.

## License

[MIT](LICENSE)

