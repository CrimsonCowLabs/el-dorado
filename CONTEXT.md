# OpenTerminal

A terminal-style financial dashboard: a Next.js frontend backed by an Express/SQLite API server that aggregates market data and provides an AI chat assistant.

## Language

**Transaction**:
The base ledger unit: one row in `transactions`, representing a single fill — a BUY or SELL of an EQUITY or an OPTION (with `option_type`, `strike`, and `expiration` set), at a given quantity, price, and `executed_at` time. A Transaction is either entered manually, AI-proposed and confirmed, or imported from a Broker's fills into a Linked Portfolio; its `source` says which (`manual`, `ai` or `broker`). See Pending Action, which already describes confirming one as "adding, editing, or deleting a Transaction".

**Position**:
An aggregated holding, computed on the fly from a portfolio's Transactions rather than stored in its own table. `GET /api/portfolios/:id/positions` in `server/src/routes/portfolio.ts` folds Transactions in execution order into one Position per distinct instrument (keyed by symbol for an EQUITY, or by symbol/`option_type`/strike/expiration for an OPTION), using an average-cost method (not FIFO). A Linked Portfolio is the exception: its Positions are the ones its Broker reports, not computed from its Transactions.

**Leg**:
A single Transaction that is one side of a multi-transaction options strategy, rather than standing on its own. A Leg's Transaction shares a `spread_id` value with its strategy's other Legs: the two Legs of a Credit Spread (ADR-0004), or the up-to-4 Legs of any multi-leg order filled at a Broker and imported into a Linked Portfolio. In a Linked Portfolio the grouping is only for display, since the Broker still reports one Position per option. A lone option Transaction is not a Leg of anything.

**Credit Spread**:
A 2-Transaction options strategy: selling one option and buying another of the same underlying/`option_type`/expiration at a different strike, for a net credit (the SELL leg's price exceeds the BUY leg's). ADR-0004 decides that its two Legs will share a `spread_id` value so they aggregate into one Position instead of two independent ones — that column and the aggregation change are not implemented yet, so today both legs still land as two independent Transactions and resolve to two independent Positions (see the "keeps two OPTION positions with different strikes ... separate" test in `server/src/routes/portfolio.test.ts`). It's the only multi-leg strategy currently named in the domain vocabulary; N-leg strategies (iron condors, etc.) are future work, per ADR-0004.

**LLM Provider**:
A named backend for AI chat completion (`anthropic`, `ollama-cloud`, a self-hosted `ollama`, or `groq`), each with its own credentials, base URL, and default model. It is chosen in the Setup Wizard or Settings, or by the `LLM_PROVIDER` env var.
_Avoid_: "Provider" alone — collides with the unrelated market-data providers in `server/src/providers/` (Binance, CoinGecko, Yahoo, Nasdaq, etc.), which are a different concept in a different domain.

**Active Provider**:
The single LLM Provider currently selected by the `LLM_PROVIDER` Setting (the env var, or a value chosen in the Settings modal; `none` turns the AI assistant off). Exactly one is active at a time, and a change applies from the next chat request. It can still hand a single in-flight request off to a Fallback Provider (see below) when it rate-limits that request — that's a per-request escape hatch, not a second Active Provider or a persistent switch.
_Avoid_: "Default provider" (ambiguous with the unset-env-var fallback to `anthropic`).

**Fallback Provider**:
The LLM Provider named by the optional `FALLBACK_LLM_PROVIDER` Setting (the env var, or a value chosen in Settings › Advanced), used to transparently retry one chat request when the Active Provider's `chat()` call fails with a rate limit (HTTP 429) it recognizes as such (`LlmProvider.isRateLimitError`). Unset by default, meaning no fallback behavior at all — this is strictly opt-in, not a second provider competing with the Active Provider. The decision is made once per request: once a request has fallen back, every remaining round of that same request's Tool Call loop keeps using the Fallback Provider, never reverting to the Active Provider mid-request; if the Fallback Provider's own call also fails, that failure is returned as-is, with no second hop.

**Tool Call**:
A single model-invoked step within a chat turn's capped agentic loop (~4-5 per turn), where the AI assistant calls a registered tool (e.g. news search) and gets a result back before continuing. Works identically under any Active Provider via the shared `tools` field on `LlmChatRequest`. Positions and Watchlist are auto-injected as plain context each turn and are not Tool Calls.

**Pending Action**:
An AI-proposed ledger write (adding, editing, or deleting a Transaction) that is held for human review rather than applied directly. The user can edit any field before confirming, or reject it outright; nothing is written to `transactions` until confirmed. Multiple Pending Actions can be open at once, and none auto-expire.

**Memory Entry**:
A distilled, AI-authored note that the assistant saves on its own to recall in later chat turns, tagged with an optional symbol and category. Raw tool output (fetched articles, quote dumps) is never saved as a Memory Entry — only the model's own summarized notes are. The user can delete a Memory Entry but cannot edit one in place.

**Audit Log Entry**:
An append-only record of one unit of AI activity — a full chat transcript, a Tool Call, a Pending Action lifecycle event, or a Memory Entry write — plus call metadata and failures. Audit Log Entries have no update or delete path, including for the user, and are retained forever.

**Vision Model**:
The model named by the `OLLAMA_VISION_MODEL` Setting (env var or Settings › Advanced), used only under `LLM_PROVIDER=ollama-cloud` or `ollama` for a chat turn whose content includes an image part, in place of that provider's regular model. When `OLLAMA_VISION_MODEL` is unset, the turn falls back to `OLLAMA_MODEL`, then the regular `LLM_MODEL`, instead of erroring. Under `groq` the equivalent is the `GROQ_VISION_MODEL` Setting, which has no fallback: an image-bearing turn is declined until it is set. Not a second Active Provider — this is a per-turn model choice within the Active Provider's own request, decided solely by whether the turn carries an image; Anthropic's Claude models see images natively under the regular `LLM_MODEL` and never need this.
_Avoid_: "Vision Provider" — it isn't a second Active Provider.

**Stored Image**:
An image attached to a chat turn, saved once to disk under `DATA_DIR/images` and referenced from then on by its content-addressed id (never re-embedded or re-sent as raw bytes). Chat history and the Audit Log's `chat`/`tool_call` entries reference a Stored Image by that id; raw image bytes are never written to the Audit Log. Only the most recent image-bearing turn (capped, like the recent-transactions snapshot auto-injected as chat context) is ever resent to an LLM Provider — an older turn's Stored Image is represented to the model as a text placeholder naming its id instead.

**Plugin**:
An npm package that extends OpenTerminal through the Plugin API: a server entry that registers server routes and AI tools, and a web entry that registers widgets. It is listed by package name in the `plugins` config (`openterminal.config.json` at the repo root) and declares its `id` and target `pluginApi` major in its package.json. Its web entry is compiled into the web build, never loaded at runtime; its server entry is loaded when the API server starts. Every listed Plugin is in the build, switched on or off: whether it is **enabled** is its `plugin.<id>.enabled` Setting (env `OPENTERMINAL_PLUGIN_<ID>_ENABLED`, else the value saved in Settings › Plugins, else its config entry, where a plain name means on), checked on every request (ADR-0010, #176). A disabled Plugin's routes answer 404, its AI tools aren't offered, and its widgets show a "this add-on is disabled" placeholder. A paid Plugin's client package is itself MIT and only calls a hosted API with the License Key; the paid value lives in that hosted API, not in the package. Decided in ADR-0008; loaded by the plugin loader (#145), with `plugins/example` as the reference Plugin.
_Avoid_: "Provider". An LLM Provider is an AI chat backend, and the market-data providers in `server/src/providers/` (Binance, Yahoo, Nasdaq, etc.) are data sources. Neither is a Plugin. A Plugin may call either one, but it isn't one.

**Plugin API**:
The generic surface a Plugin builds against: registries for widgets, AI tools and server routes, plus the core's client for calling a hosted API. A server entry gets `registerAiTool` and `registerRouter` (mounted at `/api/plugins/<id>` behind the API key); a web entry gets `registerWidget` and `routePath`. Its version and types live in `@openterminal/plugin-api` (`packages/plugin-api`). A server entry also gets `registerSetting` and `getSetting` for its Plugin Settings (Plugin API 1.1.0, #177), a web entry gets `registerTourStep` for its Tour steps (Plugin API 1.1.0, #178), and a paid Plugin can declare a `statusPath` on its hosted-API client, which Settings › Plugins shows as the Plugin's status and checks with a Check button (Plugin API 1.1.0, #180). A server entry also gets `registerMarketDataSource` for a Market Data Source (Plugin API 1.2.0, ADR-0011, #193) and `registerBroker` for a Broker (Plugin API 1.2.0, ADR-0011, #196). It is versioned by its own `pluginApi` semver (1.2.0), separate from the app version; a Plugin declares only the major (`1`), so one built for 1.0 still loads. The core refuses a Plugin built for a different major version, logs one line, and keeps running; it does the same for a Plugin that throws while loading or collides with an existing tool name or widget type. It contains no licensing code. Decided in ADR-0008. The widget registry (#143), AI tool registry (#144), plugin loader (#145) and hosted-API client, the License Key proxy (#146), are implemented.

**Plugin Setting**:
A Setting a Plugin declares for itself with `registerSetting({ key, label, description, type, options?, default? })`, where `type` is `text`, `secret`, `select` or `boolean`, and reads with `getSetting(key)`. It is stored as `plugin.<id>.<key>`, so two Plugins can use the same key, and resolves like a core Setting: env `OPENTERMINAL_PLUGIN_<ID>_<KEY>`, else the stored value, else its default, on every read. The key `enabled` is reserved for the Plugin's on/off switch. Settings › Plugins draws each one under its Plugin's heading from its declared type; a Plugin can't supply its own settings UI. A `secret` one is write-only, like the core API keys. Decided in ADR-0010 ("Plugin API 1.1.0"); declared in `server/src/plugins/settings.ts`, served by `/api/settings/plugins`.
_Avoid_: "plugin config", which is the `plugins` list in `openterminal.config.json`.

**Market Data Source**:
A source of quotes, Price Bars or option chains that a Plugin registers through the Plugin API, naming which of those data kinds it serves. While its Plugin is enabled, the core asks it first for those kinds, and the built-in market-data sources (Yahoo, Nasdaq, Finnhub, etc.) are the fallback when it fails. Kinds it doesn't name (news, congress trades, FX, macro) never reach it. When several enabled Plugins serve the same kind, the user sets their order in Settings › Plugins, and the order of the `plugins` config is the default. A source that fails, or leaves a symbol out of its answer, hands that request on to the next source, and its calls show in the provider health stats as `plugin:<id>`. A Plugin registers one with `registerMarketDataSource` (Plugin API 1.2.0); one naming a kind the core doesn't route fails the Plugin. Quotes (#193), Price Bars and option chains (#194) are routed today, with the example Plugin's demo source serving all three for the made-up symbol `OTDEMO`. Price Bars are asked for at the stored Bar Intervals (5m, 1h, 1d) and stored like any other (ADR-0009); an option chain may carry greeks, which the option chain widget shows. Bulk features (screeners, market movers, the credit-spread universe scan) never ask one. The order is set per kind under Market Data Sources in Settings › Plugins (#195) and stored as the Setting `marketData.<kind>.order`; it applies from the next request, a Plugin it names that has since been removed is skipped, and a source it doesn't name follows in `plugins` config order. The first real one is to be tastytrade's (#204). Registry in `server/src/plugins/marketDataSources.ts`.
_Avoid_: "data provider" (see LLM Provider's note on "Provider")

**Broker**:
A brokerage that OpenTerminal can read accounts from and send orders to, registered by a Plugin through the Plugin API (tastytrade first; Alpaca, IBKR, etc. later). The contract is broker-neutral and lives in the core, so the core's own UI and any other Plugin (such as a future automation Plugin) trade through whichever Broker is registered and never import a Broker's Plugin directly. A Broker covers accounts, balances, positions, orders (preview, place, replace, cancel) and fills, and declares the limits of what it can carry (maximum Legs, up to 4; instrument types; order types; time-in-force). A Plugin registers at most one, with `registerBroker` (Plugin API 1.2.0, #196); it is kept under the Plugin's id and reached only while the Plugin is switched on. Registry in `server/src/plugins/brokers.ts`. `plugins/paper-broker` is the reference Broker: it simulates two sandbox accounts with seeded positions and fills, and ships switched off in the batteries-included image.
_Avoid_: "execution provider", "Provider"

**Linked Portfolio**:
A Portfolio tied to exactly one account at one Broker. The Broker is the source of truth for its Positions and balances. Its Transactions are imported from the Broker's fills and can't be entered, edited or deleted by hand. A manual Portfolio has no Broker and works as before. One Broker login with several accounts (say, a margin account and an IRA) gives one Linked Portfolio per linked account. Every order targets one Linked Portfolio, never a Broker in general. While its Broker's Plugin is disabled, a Linked Portfolio is frozen at its last sync and takes no orders. Unlinking turns it into a manual Portfolio that keeps its Transactions. Decided in ADR-0011. Linking is done with **LINK ACCOUNT** in the Portfolio widget (`POST /api/portfolios/linked`, #196), which makes a new Portfolio; the link and the Broker's last-synced Positions and balances are stored in `portfolio_links`, synced whenever its Positions or balances are read, and kept as they are while the Broker can't be reached. Adding, editing or deleting its Transactions by hand, and proposing or confirming a Pending Action against it, is refused. Code in `server/src/linkedPortfolios.ts`. Its Transactions are imported from its Broker's fills (#197, `server/src/linkedPortfolioFills.ts`), each once, keyed by the Broker's fill id: linking imports the last 365 days, **IMPORT OLDER HISTORY** (`POST /api/portfolios/:id/fills/import-older`) goes 365 days further back each time, and while the server runs it takes live fills from a Broker that offers the optional `subscribeFills` stream, or polls one that doesn't. At start-up it catches up on the fills made while the server was down. The Legs of a multi-leg order share a `spread_id`, and the Transactions list shows them as one group.

**Pending Order**:
An order the AI assistant proposes for a Broker, held for human review the way a Pending Action is. Nothing reaches the Broker until the user confirms it, and the user can edit or reject it first. Not a Pending Action: a Pending Action writes the ledger, while a Pending Order goes to a Broker, and its fills reach a Linked Portfolio only as imported Transactions.

**Order Environment**:
Which of a Broker's environments orders and account data go to: `sandbox` (paper trading against simulated fills) or `production` (real money). Market data doesn't follow it: tastytrade's sandbox has no usable market data, so the tastytrade Market Data Source always reads from production. The Order Environment defaults to `sandbox`, and every order ticket shows which one an order will go to.
_Avoid_: "paper mode", "live mode"

**Client Order ID**:
The id the core gives every order before it reaches a Broker. The Broker must treat a repeat of an id it has already seen as the same order, never a second one, so a timed-out send can be retried safely. For tastytrade it is the order's `external-identifier`.

**Order Preview**:
A Broker's estimate of an order before it is sent: its buying-power effect, fees and the Broker's warnings. The core sends no order without one, whether the order comes from the user, a confirmed Pending Order or a Plugin.

**Trade Grant**:
A user's permission, given per Plugin in Settings › Plugins, for that Plugin to place, replace or cancel orders through a Broker. A Plugin must declare that it trades to be offered one. It is separate from the Plugin being enabled, and the Trading Switch overrides it.

**Trading Switch**:
One global on/off Setting that, when off, blocks every order from every source (the user, Pending Orders and Plugins with a Trade Grant). It doesn't affect market data or reading accounts.
_Avoid_: "kill switch"

**Batteries-included image**:
The Docker images built with every first-party Plugin (each folder in `plugins/`) installed and switched off, so a user who isn't a developer turns one on in Settings › Plugins and never touches npm or Docker. The Plugins are listed in `openterminal.batteries.json`; `docker-compose.batteries.yml` sets the `PLUGIN_SET=batteries` build arg that makes both Dockerfiles install them. The **stock image** (the default `docker compose up --build`) has no Plugins. Decided in ADR-0010; built in #181.

**License Key**:
The bearer token for a paid Plugin's hosted API, read on the server as the `OPENTERMINAL_LICENSE_KEY` Setting: the env var, else the value pasted into Settings › Plugins, where it is write-only (only its last 4 characters show, and it can be replaced or cleared). It is not asked for in the Setup Wizard. There is one key per customer account, not one per Plugin, and it covers every Plugin the account has bought (ADR-0010, #179); which Plugins it unlocks (the account's entitlements) is decided by the hosted side, and the core has no per-Plugin key. The core server attaches it when it proxies a Plugin's calls to the hosted API, and it never reaches the browser. The core never validates it; the hosted API does. A 401/403 clears that Plugin's short-lived response cache. Decided in ADR-0008 and ADR-0010. The proxy is `server/src/plugins/hostedApiClient.ts` (#146).
_Avoid_: "API key" — that's `API_KEY`, the core's own key for its non-public routes, which is unrelated.

**Price Bar**:
One OHLCV bar (open, high, low, close, volume) for one symbol at one Bar Interval, keyed by that bar's start time. Price Bars are history and are kept durably, so a stored series can be sliced again for another Chart Window without refetching it; the newest bar of a series may still be forming and is rewritten until its interval closes. It differs from the quote cache, which holds only each symbol's latest quote (a single current price with day stats, not a bar) for about a second and keeps it past a restart only as a stale fallback. Decided in ADR-0009.
_Avoid_: "candle" in prose (`Candle` is the existing code type for one), "quote"

**Bar Interval**:
The time span one Price Bar covers: 5m, 15m, 1h, 1d, 1wk or 1mo. A series of Price Bars is stored and fetched at one Bar Interval, so symbol, Bar Interval and bar time together identify a Price Bar. It differs from the quote cache, which has no interval at all, since a quote is one point in time rather than a span. Cache TTLs (about a second for a quote, seconds for a chart) are freshness settings, not Bar Intervals.
_Avoid_: "resolution", "timeframe", "range"

**Chart Window**:
The user-facing span a chart shows: 1D, 5D, 1M, 6M, YTD, 1Y, 5Y or MAX. Each Chart Window maps to one Bar Interval (1D at 5m, 5D at 15m, 1M at 1h, 6M/YTD/1Y at 1d, 5Y at 1wk, MAX at 1mo), so several Chart Windows can be slices of the same stored series. It is a view, never stored. The quote cache knows nothing about Chart Windows; the price-history service's short-lived per-window cache does, but a Chart Window is still not a storage key for Price Bars.
_Avoid_: "range" (the chart route's `range` query parameter carries a Chart Window), "period"

**Setting**:
A named configuration value that the user can change, such as `LLM_PROVIDER` or `FINNHUB_API_KEY`, read on the server through the config module (`server/src/config.ts`, `getSetting`). It resolves on every read, never cached: the env var of the same name if it is set and not empty, else the value stored in the `settings` table in `terminal.db`, else its built-in default. The UI-editable Settings are the main section shared with the Setup Wizard (`LLM_PROVIDER`, that provider's key or base URL, `LLM_MODEL`, `FINNHUB_API_KEY`), Settings › Advanced (the Fallback Provider, `OLLAMA_MODEL`, the Vision Models, `ANTHROPIC_BASE_URL`, `BARGO_API_KEY`) and Settings › Plugins (the License Key, each Plugin's enabled switch and its Plugin Settings). Deployment and security values (`DATA_DIR`, `API_HOST`, `API_KEY`, `WEB_ORIGIN`, `TRUST_PROXY`, `OPENTERMINAL_CONFIG`, tuning knobs) are env-only and not Settings. Decided in ADR-0010.
_Avoid_: "config" or "env var" for a Setting, since a Setting may be stored rather than set in the environment

**Setting Source**:
Where a Setting's current value came from: `env`, `stored` or `default`. A Setting whose source is `env` shows in the UI as "set by environment" and can't be changed there, because a stored value would never take effect.

**Test connection**:
A check of an LLM Provider's key or base URL and model, using the values typed in the Settings modal (or Setup Wizard) before they are saved; testing never saves. It sends that provider's cheapest request (`POST /api/settings/test-connection`, `server/src/llm/connectionTest.ts`) and reports success or a readable reason: missing key or base URL, bad key, unreachable, unknown model, or another provider error. A key left blank in the form is tested with its current value on the server, so a saved secret never reaches the browser. A failure is a warning only and never blocks saving, since the provider may only be down for now. Decided in ADR-0010.

**Setup Wizard**:
The first-run walkthrough of the Settings: a full-screen overlay on top of the workspace (not a separate route) with five steps: welcome; choose an LLM Provider or "Skip AI for now"; that provider's key or base URL and model, with Test connection; an optional Finnhub key; and "Here's what you can do", which offers the Tour ("Take the tour" or "Not now"). It shows whenever the `setup.completedAt` Marker is absent, so a fresh `DATA_DIR` and an existing install upgrading to it each see it once; finishing it or skipping it at any step (Esc included) sets the Marker. It uses the same fields and rules as the Settings modal's main section and never shows Advanced Settings. Env-set values don't skip it; they show as "set by environment". "Skip AI for now" saves nothing about AI. Decided in ADR-0010; `web/components/setup/SetupWizard.tsx`.
_Avoid_: "onboarding" for the wizard alone, since the Tour is onboarding too

**Tour**:
An interactive walkthrough that highlights parts of the live workspace, built on driver.js and styled with the terminal's CSS variables. Each step points at a stable `data-tour="…"` attribute (a widget's panel is `widget-<type>`), never a CSS selector. The built-in steps, in order: Sidebar, Command Palette, Chart, Watchlist, Portfolio, AI chat (which links to Settings while no LLM Provider is configured), TopBar; switched-on Plugins' steps (`registerTourStep`, Plugin API 1.1.0, #178) go between the AI chat and the TopBar, and a switched-off Plugin's are skipped. The Tour never changes the workspace on its own: a step whose target isn't on screen shows a centered card, and only its **Add it now** button adds the widget and then points at it. It starts from the Setup Wizard's last page, the TopBar's `?` button or the "Take the tour" palette command, and finishing or dismissing it sets the `tour.completedAt` Marker. Enabling a Plugin with steps never starts the Tour: the `?` button shows a "new tour steps" dot until the user takes it again (which steps were seen is kept in localStorage, since it's only a hint). Decided in ADR-0010; steps in `web/lib/tour.ts`, driver in `web/components/tour/Tour.tsx`, Plugin steps in `web/lib/pluginTourSteps.ts`.

**Marker**:
A one-time, server-side timestamp that records an onboarding step is done, such as `setup.completedAt` for the Setup Wizard and `tour.completedAt` for the Tour. Markers are stored in the `settings` table of `terminal.db` beside stored Settings, but they aren't Settings: no env var overrides them, the Settings API never lists or writes them, and the UI can only set one, never clear it (`GET /api/markers`, `PUT /api/markers/:name`; `MARKERS` in `server/src/config.ts`). They live on the server, not in localStorage, so a new browser doesn't start onboarding again. Decided in ADR-0010.
