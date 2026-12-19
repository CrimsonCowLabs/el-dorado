# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary: the self-hosting retail trader.** They run their own El Dorado instance on their own machine, a home server, Tailscale or a LAN. They trade equities and options actively, Credit Spreads especially, and are technical enough to clone the repo, run `npm install` or start the Docker image. They use it to watch markets, keep a Portfolio, place orders through a Broker and ask the AI assistant for research and ledger changes. The session is long, dense and keyboard-driven, often beside a brokerage platform.
- **Equally first-class: the paying Plugin customer.** This is the same trader after buying one or more paid Plugins on localfile.studio. They paste one account-wide License Key on the Plugins page and expect the premium panels to work. If the key is missing or rejected, only those panels are disabled and nothing else changes (ADR-0008, ADR-0010, ADR-0015).
- **Secondary: the Admin of a shared instance.** The first User is an Admin. Admins add Users or open Sign-up (Closed, Invite or Open), switch Plugins on and off, set server-wide Settings and decide whether Shared AI lends the server's LLM Provider. An Admin can never read another User's data (ADR-0021).

## Product Purpose

El Dorado is a Terminal-style workspace for markets, portfolios and trading, built on free, public market data. Its purpose is to give a retail trader something close to a professional terminal without a $2,000-a-month subscription. It does this by combining many free data sources with fallback chains, so that one source's failure never takes the app down. Beyond showing the market, it is a workspace that also trades and manages a Portfolio. Every write, whether from a person, the AI or a Plugin, passes through gated, auditable paths.

Success means the trader keeps it open all session and trusts what it shows and does. Data stays live or is honestly marked "as of". Nothing trades or changes the ledger without their confirmation. A Plugin they bought keeps working for the lifetime of the product.

## Positioning

- **Free core, self-hosted, MIT.** It needs no API keys, signup or subscription, and nothing free today will move behind a paywall (ADR-0008).
- **Anti-subscription paid Plugins.** Each Plugin is bought once and owned for the life of the product. One License Key covers every Plugin an account has bought. The paid value lives in a hosted API, and the core contains no licensing code. The storefront voice is "Software you own. Files you keep." (ADR-0015).
- **An AI that acts only through gated writes.** The assistant proposes Pending Actions and Pending Orders, and nothing happens until the user confirms. Every step goes into the append-only Audit Log (ADR-0002).
- **One core order path.** Every order gets an Order Preview, a Client Order ID, the Trading Switch and an Audit Log Entry, whether it comes from the order ticket, a confirmed Pending Order or a Plugin. An order whose preview has warnings waits for the user to acknowledge them, and a Plugin can never send past them.

## Operating Context

- The user works in a widget-based Workspace of draggable, resizable panels: chart, quote, watchlist, news, screener, heatmap, options chain, crypto, macro, calendar, Portfolio, order ticket, open orders, Credit Spread Scanner, Congress trades and AI chat. Plugins can add more widgets. The Workspace is kept on the server, and localStorage only caches it (ADR-0017).
- A sticky TopBar holds the Workspace, Accounts and Settings pages (ADR-0018). The ⌘K command palette and the ⌥1–⌥9 shortcuts for adding widgets drive navigation.
- Quotes refresh every second and the heatmap every few seconds. The trading day follows market sessions: 23/5 sessions, extended hours and per-symbol options windows (ADR-0012, ADR-0013).
- First run goes through the Setup Wizard and a Tour. After that, Settings are stored in SQLite, with env vars layered on top (ADR-0010).
- The app is reached at a configured `WEB_ORIGIN`, often over plain HTTP or an IP address, where browsers allow no passkey. The sign-in page doubles as the landing page, and no other page is public.
- Brokers come from Plugins (paper-broker, tastytrade, Robinhood). A Linked Portfolio shows the Positions that its Broker reports.

## Capabilities and Constraints

- The domain vocabulary in `CONTEXT.md` is binding, including its _Avoid_ lists. Examples: "LLM Provider", never "Provider" alone; "User", never "account" alone; "API Token", never "API key".
- Market data must degrade gracefully. Fallback chains serve the data where possible. When every source fails, stored Price Bars are shown with an "as of" time, and a missing data source must not crash a widget.
- Trading, the ledger and AI writes stay behind confirmation: Pending Actions, Pending Orders, the Order Preview, the "I've read these warnings" acknowledgement, the Trading Switch and Trade Grants.
- Each User's data belongs to that User alone. Admin-only controls are visible and usable only by Admins.
- Plugins extend the app through the Plugin API (`packages/plugin-api`): widgets, AI tools, routes, Market Data Sources and Brokers. Plugin UI must sit inside the core app without breaking it.
- The stack is Next.js (`web/`) and an Express/SQLite API (`server/`), in TypeScript, distributed by self-hosting and a batteries-included Docker image.

## Brand Commitments

- The name is **El Dorado**, a Crimson Cow Labs product. It is a fork of ErTasselli/OpenTerminal, and that credit and the original MIT copyright notice must stay.
- The paid side lives on localfile.studio, with the voice "Software you own. Files you keep." That voice is anti-subscription.
- Product voice: plain and exact, using the domain terms. Warnings and errors say what happened and why.
- The current visual look is the **incumbent, not a commitment**: amber on black, all monospace, 12px, Terminal-style density (`web/app/globals.css`). A replacement visual world is allowed. The behavioral commitments of the Terminal style stay: information density, keyboard-first operation and live data.
- **The Workspace keeps its layout:** a sticky header over a grid of widgets, with the look and feel of a Bloomberg-style terminal. A new visual world restyles it but does not reorganise it. Every other page (sign-in and the signed-out pages, Accounts, Settings, Plugins) is fully open to redesign.

## Evidence on Hand

- Screenshots of the current UI: `docs/screenshots/` (dashboard, chart, heatmap, crypto, news).
- Product docs: `README.md`, the `CONTEXT.md` glossary and decision records in `docs/adr/` (0001–0021).
- Example and first-party plugins: `plugins/example`, `plugins/paper-broker`, `plugins/tastytrade`, `plugins/robinhood`.
- Absent, and not to be invented: testimonials, user counts, performance benchmarks, press, and Plugin prices or a Plugin catalog.

## Product Principles

1. **Trust before speed.** Nothing trades, changes the ledger or spends money without the user's confirmation, and every action can be audited.
2. **Honest data.** Data is live, or it is labeled with how old it is. One failing source never takes the workspace down.
3. **Dense and keyboard-first.** The workspace serves someone who keeps it open all day, so every screen favors scanability and shortcuts over hand-holding.
4. **Own it.** Self-hosted, a free core that stays free, and paid Plugins bought once. Losing a License Key disables only the panels that need it.
5. **Each User's data is their own.** That holds even for an Admin.

## Accessibility & Inclusion

No formal standard. Required: the whole app works from the keyboard, and text and data meet readable contrast against their background, including up/down colors and dimmed states.
