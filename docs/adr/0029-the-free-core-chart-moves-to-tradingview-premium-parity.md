---
status: accepted
---

# The Free Core chart moves to TradingView Premium parity

ADR-0028 set the Free Core chart's target at TradingView Plus, and epic #157 built it: Bar Intervals, Drawings, uncapped Indicators, Price Alerts on prices, lines and Indicators, multi-chart layouts, Symbol Comparison, Chart Types, the Volume Profile and Bar Replay. The target now moves up a tier, to TradingView Premium. ADR-0028's paid line is unchanged: everything here runs on the User's own server, so it all belongs to the Free Core, and nothing in the Workspace upsells. A TradingView subscription itself gives El Dorado nothing to embed; this is about what our own chart and server do.

The order is set by what the self-hosting trader uses every day, then by cost. Each item below names the decisions already taken for it.

1. **Options Levels** (already promised by ADR-0028, not yet built). The Market Data Source contract in the Plugin API gains a required option-chains member, with no back-compat for older Plugins. The tastytrade and Robinhood Plugins implement it, and Nasdaq and Yahoo stay as free fallbacks, labelled delayed. Max pain and the implied move are worked out for one expiry, picked in the overlay's settings and defaulting to the nearest. The implied move is the mid of the at-the-money straddle, drawn as a ± band around the last close. Gamma exposure is summed over every expiry within 45 days (capped at the nearest 12; see the amendment below). They are drawn as a Chart Overlay registered through `registerChartOverlay`: lines for max pain, the call wall, the put wall and the zero-gamma flip, the implied-move band, and open interest by strike as a histogram on the right edge (the options volume profile). Each part can be switched on or off. A snapshot after each close is kept per User and symbol in its own table in terminal.db, and past days draw as step lines behind the live levels.
2. **Several Watchlists, kept on the server per User.** The existing list becomes the User's first, named "Watchlist". The Watchlist widget gets a list picker, and each widget remembers its own list in the Workspace.
3. **Webhook delivery and expiry for Price Alerts.** An alert can name a webhook URL and a message body with TradingView-style placeholders (`{{ticker}}`, `{{close}}`, `{{time}}`, `{{interval}}`), so receivers built for TradingView alerts work unchanged. The default body is El Dorado's own JSON. Expiry is optional and off by default. An expired alert shows as Expired and can be resumed with a new date.
4. **One condition model, a flat AND.** A list of up to 5 of the existing condition shapes (on a price, a line Drawing or an Indicator), all of which must hold. There is no OR and no nesting, as with TradingView's multi-condition alerts. Multi-condition Price Alerts are its first use.
5. **Watchlist alerts:** one condition list watched across every symbol of a Watchlist.
6. **A technical screener:** the condition model run over a Watchlist or the S&P 500 on 1D Price Bars from stored history, on demand and on a schedule after the close. Results show in a widget, and a row sets the active symbol. Intraday scans come later.
7. **Chart extras:**
   - CSV export of every loaded bar, with OHLCV and one column per output of every Indicator on the chart.
   - Spread charts typed into the symbol search (`AAPL/SPY`, `2*AAPL-GOOG`: symbols, numbers, `+ - * /` and brackets), worked out over the bars both sides share. A spread's Drawings and alerts are kept under its normalized expression, as if it were a symbol.
   - Indicators on Indicators.
   - Indicator templates.
   - Custom Bar Intervals typed into the picker (3m, 2h, 2D, 3W), each built from the nearest stored series that divides it and aligned to the session open, as 4h is. They need no new storage.
8. **Volume candles, then TPO.** Volume candles are a Chart Type whose width follows volume. TPO uses 30-minute brackets over regular hours, one profile per day, with the POC and a 70% value area marked.
9. **A backtester on built-in rules.** Entries and exits are written in the condition model, never as scripts. It is long or short, with one position at a time, filled at the next bar's open, with a fixed commission and a slippage setting. It reports the trades, net P&L, win rate, max drawdown and an equity curve, and marks entries and exits on the chart.
10. **Trading from the chart,** equities first, on any Broker that places orders. Working orders and positions are drawn as lines. Dragging an order line or right-clicking the chart opens the existing Order Preview with its warnings, so no order is sent or changed in one click and no confirmation is skipped. The Trading Switch and Trade Grants apply as everywhere else. Option positions aren't drawn yet.

The work is tracked as four epics: Options Levels; Watchlists, alerts, the screener and the backtester; chart extras and Chart Types; and trading from the chart.

## Still left out

- **Pine-style user scripting** of Indicators or strategies.
- **Simulated trading in Bar Replay.**
- **Renko, Kagi, point and figure and line break,** for ADR-0028's reason: they need bars built from price moves, which the Price Bar store doesn't hold.
- **Second and tick intervals, and the volume footprint,** which need sub-minute or tick data that the Price Bar store doesn't hold. Before reopening them, check whether a Broker's feed can serve that data.
- **Auto chart patterns, financials on the chart, alerts on financial metrics, yield curves, a bond screener, AI screening and alert generation, and an El Dorado MCP server.** The AI assistant already covers part of this.

## Considered options

- **Stop at Plus.** Rejected: the self-hoster's reason to keep paying TradingView would then be Premium's options levels, screener, watchlist alerts and backtesting, all of which can run on their own server.
- **Sell the backtester, the screener or Options Levels as paid Plugins.** Rejected for ADR-0028's reasons: they run on the User's machine, so an MIT client package can't gate them, and the core carries no licensing code.
- **A Pine-compatible scripting language for strategies.** Rejected again: it's a language to design and maintain, and built-in rules over the Indicator registry cover the common strategies. The chart and alerts already calculate those Indicators the same way.
- **Nested AND/OR conditions.** Rejected for now: a flat list stays easy to edit in a form and matches TradingView. Nesting can be added later without breaking stored alerts.
- **The implied move from implied volatility** (price × IV × √(days/365)). Rejected in favour of the straddle: it comes straight from the chain with no IV model, and it's how spread traders quote the move.

## Consequences

- ADR-0028's target of "TradingView Plus with none of its caps" is replaced by Premium, and its list of exclusions by the one above. Its paid line, its no-upsell rule and its choice of lightweight-charts stand.
- Plugins that serve market data must implement option chains in the same release as the core change, since no older Plugin is detected or tolerated.
- The Options Levels glossary entry says history builds up "for watchlist symbols". Once several Watchlists exist, that means the symbols on any of the User's Watchlists.
- The condition model becomes a shared contract between Price Alerts, the screener and the backtester. Changing it touches all three.
- Each ticket updates the CONTEXT.md entries it changes when it lands. New terms (Watchlist, Condition, Screener, Backtest, Spread Chart) get entries then.

## Amendment: gamma exposure sums at most the nearest 12 expiries

Gamma exposure is summed over the expiries within 45 days, but only the nearest 12 of them (`GAMMA_EXPOSURE_MAX_EXPIRIES` in `server/src/chartOverlays/builtins.ts`, #193). A symbol with daily expiries, such as SPY, has about 30 in that window. Reading every one would mean streaming each chain's contracts at once, and tastytrade's DXLink session takes at most 1,000 at a time, so the chains would crowd each other out and the overlay would answer slowly or not at all. The nearest expiries carry most of the gamma, so the walls and the flip change little without the far ones.

When expiries are left out, the overlay's notes say so. Raising the cap is a change to that one constant, once a Broker's feed can take more.
