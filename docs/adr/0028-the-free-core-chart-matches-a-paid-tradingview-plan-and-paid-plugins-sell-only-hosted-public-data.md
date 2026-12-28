---
status: accepted
---

# The Free Core chart matches a paid TradingView plan, and paid Plugins sell only hosted public data

El Dorado should replace a paid TradingView subscription for the self-hosting trader, and paid Plugins should still have something worth buying. The obvious way to do both is to keep the chart's premium features (more indicators, drawings, multi-chart layouts, alerts) behind a paid Plugin. ADR-0008 rules that out. Paid Plugin client packages are MIT and public, and the core carries no licensing code, so any feature that runs on the User's own machine can be unlocked by anyone who reads the source. Alerts are included, because a self-hosted server is always on.

So the line is drawn by where the value runs, not by how premium a feature looks:

- **The Free Core chart matches TradingView Plus, with none of its caps.** In build order: Bar Intervals the User picks (with Chart Window becoming a zoom preset), Drawings, any number of Indicators with editable parameters, Price Alerts checked by the User's own server, multi-chart layouts and symbol comparison, more chart types and volume profile, then bar replay. Indicators and Chart Overlays are registered through the Plugin API (`registerIndicator`, `registerChartOverlay`), and the core's own are registered the same way.
- **El Dorado never licenses market data.** Real-time quotes, Price Bars and option chains come from the User's own Broker through its Market Data Source (ADR-0011), under the User's own exchange entitlement. Without a Broker, the free sources serve them and the chart says they are delayed. Options Levels (gamma exposure, max pain, implied move) are computed on the User's server from those chains, and their history builds up locally from a snapshot after each close.
- **A Chart Overlay of data the Free Core already fetches is free.** That covers earnings dates, recent insider trades and recent Congress trades.
- **A paid Plugin sells hosted depth and derived insight over public data that is free to collect:** full history, profiles, detection and alerts, built by the Licensing Service from government portals and SEC EDGAR. congress-pro is the first. insider-pro (full Form 4 history, cluster buys, insider track records) is the second, built after congress-pro launches. institutions-pro (13F, 13D/13G) waits.
- **Nothing in the Workspace upsells.** The chart shows no locked or greyed-out entries for Plugins the User hasn't installed. Discovery is one plain link to localfile.studio on the Plugins page.

## Considered options

- **Gate client-side chart features with a closed-source Plugin package.** Rejected: it can be cracked, it breaks ADR-0008's rule that paid client packages are MIT and public, and it would keep the Free Core short of the paid TradingView plan it is meant to replace.
- **A hosted El Dorado (SaaS) where features can be gated on our server.** Rejected: it is a second product, against "Own it" in PRODUCT.md, and it would put Users' data on our machines.
- **Sell options-derived levels or deep intraday history as paid Plugins.** Rejected: both need a licensed bulk data feed, which is an ongoing cost against one-time prices (see the ADR-0015 amendment) and a licence for us to manage. A self-hoster with a Broker already has the data, so the levels can be computed locally for free.
- **Show paid overlays as locked entries in the chart menu.** Rejected: the MIT core would advertise, and it would have to know what the User is entitled to, which edges toward licensing code.

## Consequences

- The paid line is narrower than "premium charting". Its value is public-filings data with full history that a self-hoster can't build in an evening, not chart features.
- Chart Window no longer maps to one Bar Interval, and Bar Interval gains shorter and in-between spans (1m, 30m, 4h). The glossary entries change when that ticket lands.
- A Price Alert's delivery channels (in the app, plus ntfy or Telegram the User sets up) run on the User's server. Delivery through our hosted service, for when the home server can't be reached from outside, may later be a paid Plugin.
- The chart library is chosen in the tickets. The current one, lightweight-charts, has no built-in drawing tools.
