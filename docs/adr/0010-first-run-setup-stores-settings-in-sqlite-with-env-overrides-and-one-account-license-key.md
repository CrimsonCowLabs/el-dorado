---
status: accepted
---

# First-run setup stores Settings in SQLite with env vars on top, and one account-wide License Key is set in the UI

> **Amended by [ADR-0018](0018-the-web-app-has-workspace-accounts-and-settings-pages-under-a-sticky-topbar.md) and [ADR-0021](0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md).** The Settings modal is now the Settings page. Server-wide Settings can be changed only by an Admin; each User changes their own Personal settings (their LLM Provider, Brokers and Profile).

> **Partly superseded by [ADR-0015](0015-el-dorado-sells-one-time-plugin-licenses-through-a-self-run-rust-licensing-service.md).** The suite is no longer an entitlement covering every Plugin: a bundle covers only the Plugins that exist when it is bought. ADR-0015 also says who mints the key (our Licensing Service, not Polar) and renames `OPENTERMINAL_LICENSE_KEY` to `ELDORADO_LICENSE_KEY`. Everything else here stands.

> **Renamed by [ADR-0015](0015-el-dorado-sells-one-time-plugin-licenses-through-a-self-run-rust-licensing-service.md).** This ADR predates the rebrand to El Dorado; its old product, env var, config, package and manifest names are kept as historical text.

Today every OpenTerminal setting is an environment variable. `.env.example` documents about twenty of them, and a user who wants the AI assistant has to find the right ones, put them in a file, and restart. For the people we want to reach, who are not developers, this is where they give up. It is also less reliable than the docs make it look: **nothing in the server loads `.env`**. There is no dotenv and no `--env-file`, so with `npm run dev` a `.env` file is silently ignored, and only exported shell variables count. `.env` only does anything under `docker compose`, which reads it on the host to fill in each service's `environment:` block. (Amended with #184: this paragraph describes the app when this ADR was written. Epic #169 implemented the decision below, so the Settings in the first two tiers can now be set in the UI as well as by env var, and since #183 the root `npm run dev` and `npm start` load the repo root's `.env`.)

We want a first-run Setup Wizard and a Settings screen in the web UI, so that nobody needs to edit a file to configure the app. This ADR records where those settings live, how they relate to env vars, what the UI may change, how the first run is detected, how the Tour fits in, how Plugins join in, and how the License Key from ADR-0008 becomes a UI setting.

## Decision

### Settings live in `terminal.db`, and env vars win

A **Setting** is a named configuration value that the server reads through one config module (`server/src/config.ts`, `getSetting(name)`). Each Setting resolves in this order:

1. **env**: the environment variable of the same name, if it is set and not empty;
2. **stored**: the value saved from the UI, in a `settings` table in `DATA_DIR/terminal.db`;
3. **default**: the built-in default, or none.

Where a value came from is its **Setting Source** (`env`, `stored` or `default`), and the API reports it with each Setting. A Setting whose source is `env` is shown in the UI as "set by environment" and can't be edited there, because a stored value would never take effect.

- Existing setups keep working with no changes, because env always wins. Docker users who keep a `.env` next to `docker-compose.yml` see their values as "set by environment".
- The wizard never writes `.env`. In Docker it couldn't: the server runs in a container and `.env` sits on the host. Stored settings persist in the `terminal-data` volume along with the rest of `DATA_DIR`.
- The table goes in `terminal.db`, not `cache.db` or `price-bars.db`, because settings are user data that must survive a cache reset (see ADR-0009, "Where the bars live").
- `getSetting` is read on every call, not once at startup. The LLM Providers already read `process.env` on each request, so a change saved in the UI applies on the next request, with no restart. (Amended with #184: the LLM Providers now read `getSetting` instead of `process.env`, and it too resolves on every call.)

### What the UI can change

Settings fall into three tiers:

| Tier | Settings |
|---|---|
| **Setup Wizard and Settings** | `LLM_PROVIDER` (Anthropic, Ollama Cloud, self-hosted Ollama, Groq, or none), that provider's key or base URL, `LLM_MODEL`, `FINNHUB_API_KEY` |
| **Settings only ("Advanced")** | `FALLBACK_LLM_PROVIDER`, `OLLAMA_MODEL`, `OLLAMA_VISION_MODEL`, `GROQ_VISION_MODEL`, `ANTHROPIC_BASE_URL`, `BARGO_API_KEY`; plugin enable/disable, Plugin Settings and the License Key (below) |
| **Env only, never in the UI** | `DATA_DIR`, `API_HOST`, `API_KEY`, `WEB_ORIGIN`, `TRUST_PROXY`, `OPENTERMINAL_CONFIG`, tuning knobs (`PROVIDER_FETCH_TIMEOUT_MS`, scheduler delays, fetch concurrency), contact strings (`SEC_EDGAR_CONTACT` and similar), `YAHOO_USER_AGENT` |

(Amended with ADR-0014: `LLM_PROVIDER` also offers OpenAI Codex (`openai-codex`). Its credentials are a Provider Sign-in created by a **Sign in with ChatGPT** button, not a key or base URL, and not a Setting: no env var overrides it.) The env-only tier holds deployment and security settings. Changing where the API listens, which origin may call it, or which key protects it from a browser served by that same API is the wrong way round. `DATA_DIR` can't be a stored Setting anyway, because the settings table lives inside it. Only the Settings in the first two tiers move to `getSetting`; everything in the env-only tier keeps reading `process.env` directly. (Amended with #185: `BARGO_API_KEY`, the optional key that only raises Bargo's rate limit for congressional trades, was in no tier. It joins the Advanced tier as a secret. Like `FINNHUB_API_KEY` it is an optional market-data key, but it stays out of the Setup Wizard because Bargo works without one.) (Amended with #190: env-only variables still read `process.env`, not `getSetting`, but an empty value now counts as unset there too, as it does for Settings and the `.env` loader. Most go through the small helpers in `server/src/env.ts` (the web app has its own `web/lib/env.ts`); a blank or non-numeric value for a number keeps its default.)

### Secrets are write-only

API keys (and any Plugin Setting of type `secret`) are stored as plaintext in the settings table. That is the same trust level as a `.env` file on the same disk. Encrypting them with a key kept on that disk would protect nothing.

Through the API they are **write-only**. A read returns `{ set: true, last4: "a1B2", source: "stored" }` and never the value, so a raw secret never reaches the browser. The user can replace or clear a secret but can't read it back. Audit Log Entries never contain secret values.

### Who can change Settings

The settings endpoints sit behind the existing `X-Api-Key` check, the same as the portfolio and AI routes. There is no separate admin password. That matches the current trust model: the bundled web app gets the API key automatically, so whoever can open the web UI is treated as its owner. README › Security defaults gains a line saying that anyone with access to the web UI can change Settings, which is one more reason to set `API_KEY` and `WEB_ORIGIN` before exposing the app. (Amended with [ADR-0016](0016-the-web-app-has-one-owner-account-signed-in-with-a-passkey-or-a-password.md): the web app now has one Owner Account and serves nothing to a browser that isn't signed in, so whoever opens the web UI must also sign in before they can change Settings. Settings still have no admin password of their own: the signed-in owner can change them. The Setup Wizard gains a first step, creating that account, at its own `/setup` page.)

### The Setup Wizard and how a first run is detected

The **Setup Wizard** is a full-screen overlay on top of the workspace in the single-page web app, not a separate route. Its steps are: welcome; choose an LLM Provider (or "skip AI for now"); that provider's key or base URL and model, with a **Test connection** button; an optional Finnhub key; and a final "here's what you can do" page. That page offers the Tour and notes that add-ons can be enabled in Settings. (Amended with #255: Plugins moved out of Settings to the Plugins page (#252), so when at least one Plugin is installed the page instead names the installed Plugins and says to switch them on with the Command Palette's **Plugins** command. With none installed it says nothing about add-ons. The wizard still has no Plugin steps or buttons.)

- **Test connection** sends that provider's cheapest request (listing models, or a one-token chat), using the values typed in but not yet saved. If the test fails, the user sees a warning and can still save, because the provider may be down only for now.
- **First run is detected by a stored marker, not by a missing `.env`.** The wizard appears whenever the `setup.completedAt` marker is absent. Finishing or skipping the wizard (skip counts as done) sets it. (Amended with #174: a marker is kept in the same `settings` table but is not a Setting. No env var overrides it, the Settings API never lists or writes it, and it has its own endpoints, `GET /api/markers` and `PUT /api/markers/:name`. Treating it as a Setting would have offered it as an editable field.) Env vars that are already set don't skip the wizard; the wizard shows them as "set by environment".
- Existing installs that upgrade see the wizard once, even if they already have data and env vars. It can be dismissed with one click, and it introduces the Settings screen and the Tour.
- The marker is stored on the server, not in localStorage. It's a single-owner app, so a new browser or cleared site data shouldn't start onboarding again. The workspace layout stays in localStorage as it is today. (Superseded by [ADR-0017](0017-the-workspace-is-kept-on-the-server-and-localstorage-only-caches-it.md), #43: the Workspace is now kept on the server too, for the same reason, and localStorage only caches it.)

The **Settings** screen is a modal opened from a gear icon in the TopBar and a "Settings" command in the Command Palette. It shows the same fields as the wizard, plus the Advanced and Plugins sections. The wizard is simply the first time through it.

### The Tour

The **Tour** is an interactive walkthrough that highlights parts of the live UI. It is built on driver.js (MIT, no dependencies, about 5 KB), styled with the terminal's CSS variables. It attaches to stable `data-tour="…"` attributes, not CSS selectors. Its built-in steps, in order:

1. Sidebar: adding widgets, ⌥ shortcuts, resetting the layout
2. Command Palette (Ctrl/⌘+K)
3. Chart, and how linked widgets follow the active symbol
4. Watchlist
5. Portfolio: adding a Transaction
6. AI chat. If no LLM Provider is configured, this step says so and links to Settings.
7. TopBar: Settings, the `?` help button, the build SHA

Plugin steps (below) come after step 6 and before step 7.

- **The Tour never changes the workspace on its own.** Users can move or remove widgets, and the AI chat and portfolio widgets aren't in the default layout at all. When a step's target isn't on screen, the step appears as a centered card that explains the feature and offers **Add it now**. That button adds the widget and then points at it.
- The wizard's last page offers **Take the tour** or **Not now**. The Tour can be started again at any time from a `?` button in the TopBar and a "Take the tour" palette command.
- It has its own server-side marker, `tour.completedAt`, separate from `setup.completedAt`.

### Plugins: compiled in, switched on or off at runtime

ADR-0008 keeps Plugins in the build: a web entry is compiled into the Next.js build and can't be loaded at runtime. That still holds, and **installing a plugin from the UI (npm install, rebuild, restart) is out of scope**. What the UI controls is whether an installed Plugin is **enabled**:

- Every Plugin listed in `openterminal.config.json` is in the build. Each one has an `plugin.<id>.enabled` Setting. Its default comes from the config: an entry can be a plain package name, which is enabled by default and matches how a listed plugin behaves today, or `{ "name": "...", "enabled": false }`.
- The server loads every listed Plugin at startup, as it does now, and gates each one **on each request** by its `enabled` Setting. A disabled Plugin's router answers 404, and its AI tools are left out of the tool list sent to the LLM Provider. In the browser, its widgets aren't offered in the add-widget menu, and any of its widgets already in the workspace show a "this add-on is disabled" placeholder. Its Tour steps are skipped. The Plugin API only gives a server entry `registerRouter` and `registerAiTool`, so per-request gating covers everything a Plugin can do, and switching it needs no restart. The web app picks up a change on the next page load.
- A **batteries-included** build and image ship with every first-party Plugin installed and disabled by default. ADR-0008 makes paid plugin clients MIT and public (the paid value is behind the hosted API), so they can be shipped this way. A user who isn't a developer turns a Plugin on and pastes a License Key, and never touches npm or Docker. The stock build and image stay as they are, with no plugins. (Amended: the batteries-included image is now the default. Both Dockerfiles default `PLUGIN_SET` to `batteries`, and `docker-compose.yml` passes `PLUGIN_SET` through with `batteries` as its default, so a plain `docker compose up --build` installs every first-party Plugin, switched off. `docker-compose.batteries.yml` is gone. The stock image is still built with `PLUGIN_SET=none`. Every Plugin starts switched off, so the default image behaves like the stock one until a user switches one on, and a user should not have to find a second compose file to get Plugins they can already see in the README.) (Amended with #144: either image can also include extra Plugins installed from npm at build time, listed in `eldorado.extra.json`, which is empty in the repo. With none listed, both images are as described here.) (Amended with #151: the example Plugin is left out of the batteries-included image. It is the reference for Plugin authors, not something a user is offered, and is tried from source.)

### Plugin API 1.1.0

Three additions to the Plugin API. They don't break anything, so `pluginApi` goes from 1.0.0 to **1.1.0**, and plugins built for 1.0 keep loading.

- **Plugin Settings.** A server entry calls `api.registerSetting({ key, label, description, type: "text" | "secret" | "select" | "boolean", options?, default? })` and reads values with `api.getSetting(key)`. Values are stored namespaced as `plugin.<id>.<key>`, and the env var `OPENTERMINAL_PLUGIN_<ID>_<KEY>` (upper-cased, non-alphanumerics as `_`) overrides them, with the same order as core Settings. The Settings screen draws these declared fields itself under each Plugin's heading, so a Plugin can't supply its own React settings panel. `secret` fields follow the write-only rule. (Amended with #203: a trading Plugin's Trade Grant (ADR-0011) is stored in the same namespace, as `plugin.<id>.tradeGrant`, but it isn't a Plugin Setting. No env var overrides it and the `plugins` config gives it no default, so only the user can grant one, in Settings › Plugins. The capital G keeps it apart from a Plugin's own keys, which are lower-case.)
- **Tour steps.** A web entry calls `api.registerTourStep({ id, target, title, body })`, where `target` is a `data-tour` id inside the Plugin's own widget. A missing target falls back to the centered card with **Add it now**. Enabling a Plugin later doesn't start the Tour again; the `?` button shows a small "new tour steps" dot until the user takes it again.
- **Status path.** A paid Plugin may declare a `statusPath` on its hosted-API client. Settings › Plugins shows each paid Plugin's status as reported by its hosted API: **active** (2xx), **not included in your license** (401/403), **unreachable**, or **not checked yet**. The status updates from proxied calls as they happen, and a **Check** button calls `statusPath` through the proxy. The core only displays the hosted API's answer; it decides nothing. (Amended with #180: two more states show what the core can say without inventing an answer. **No License Key set** means there was no key to ask with, so nothing was asked; showing "not included" would claim an answer the hosted API never gave. **Rate limited** is a 429, which says nothing about the license either way. Only answers from the client that declared `statusPath` count, never one served from the cache, and Check skips the cache, so a cached 2xx can't hide a later revocation. The status is held in memory per Plugin and per License Key, so it reads "not checked yet" after a restart or a key change.)

Plugins don't add steps to the Setup Wizard. The wizard covers core settings only.

### The License Key becomes a UI setting, one per account

This **supersedes ADR-0008's rule that the License Key is "read only from the `OPENTERMINAL_LICENSE_KEY` env var"**. Everything else in ADR-0008 stands.

- The License Key is a Setting like any other: `OPENTERMINAL_LICENSE_KEY` from env, otherwise the stored value, otherwise none. It is a secret, so it's write-only. It never reaches the browser, and the hosted-API proxy (`server/src/plugins/hostedApiClient.ts`) reads it through `getSetting`. It is set in Settings › Plugins, not in the Setup Wizard, because a new user hasn't bought anything yet.
- **There is one License Key per customer account, not one per plugin.** We considered a key per plugin with a separate suite key, and a per-plugin override on top of one account key. Both would bring the idea of "which key unlocks which plugin" into the core and make a user who isn't a developer manage several keys. Instead, the key identifies the **account**, and the hosted side keeps the account's **entitlements**. Buying plugin A gives the account `{A}`. Buying B and C later adds them to the same account and the same key: the user changes nothing, and B and C start answering 2xx. The suite is just an entitlement that covers every plugin. ADR-0008 already makes the proxy clear a Plugin's cache on 401/403, so an earlier "not included" answer is never served stale after a purchase.
- **What this requires on the hosted side (private repo):** issue one key per account on the first purchase and reuse it for every later purchase, so checkout must recognise an existing customer; check entitlements on each request through **one entitlement service shared by every paid Plugin's hosted API**, with caching short enough or invalidated on purchase; let users rotate a key, with the new key still covering the whole account; and merge duplicate accounts through support or billing, not in the core.
- If duplicate accounts turn out to be common, a per-plugin key override can be added later as an ordinary Plugin Setting through `registerSetting`, without changing this design.

The name stays **License Key** and the env var stays `OPENTERMINAL_LICENSE_KEY`. Buyers know the term, and CONTEXT.md notes that one key covers every plugin on the account.

## Considered options

- **The wizard writes `.env`.** Rejected: under Docker the server can't reach the host's `.env`, nothing outside Docker loads `.env` at all, and rewriting a hand-edited file risks losing the user's comments and values. (Amended with #184: since #183 the root `npm run dev` and `npm start` do load `.env`. The other two reasons still hold.)
- **Skip the wizard when env vars already configure the app.** Rejected: a marker is simpler and more predictable, and the wizard is still useful for introducing Settings and the Tour. Env-set values show as "set by environment".
- **react-joyride for the Tour.** Rejected: it has historically been slow to support new React versions, and the web app is on React 19. **A home-made overlay** was rejected because positioning, scrolling and resize handling are fiddly to get right.
- **Installing plugins from the UI.** Rejected for now: it needs `npm install` and a Next.js rebuild at runtime, which can't work in an immutable Docker image and reverses ADR-0008's build-time model.
- **A key per plugin, or a per-plugin override.** Rejected; see "The License Key becomes a UI setting".

## Consequences

- New: the `settings` table and `server/src/config.ts`. The LLM Provider files, `finnhub.ts`, `finnhubNews.ts` and `hostedApiClient.ts` move from `process.env.X` to `getSetting("X")` for the UI-editable Settings.
- New endpoints, all behind `X-Api-Key`: read and update Settings (secrets write-only), test an LLM Provider connection with values that aren't saved, and list Plugins with their enabled flag and status, with a check action for each.
- The `plugins` config accepts `{ "name", "enabled" }` entries alongside plain names. Plugin API 1.1.0 adds `registerSetting`/`getSetting`, `registerTourStep` and `statusPath`.
- New web dependency: driver.js.
- Docs: README Quick start points to the Setup Wizard. The env-var sections move under "Configuring with environment variables (advanced)". `.env.example` explains that env vars override UI Settings. Security defaults gains the Settings line above.
- Separately, `npm run dev` should actually load `.env` (for example with Node's `--env-file-if-exists`). When this ADR was written, a `.env` there was silently ignored, whatever this ADR decides. (Amended with #183: the root `npm run dev` and `npm start` now load the repo root's `.env` before starting the api and web, so both see it. A variable already set in the shell wins, and an empty value, in the file or the shell, counts as unset, as `${KEY:-}` does in `docker-compose.yml`. A value from `.env` is env, so Settings shows it as "set by environment". Docker is unchanged.)
- Until this was implemented, every Setting was env-only and `OPENTERMINAL_LICENSE_KEY` was read from env only, as ADR-0008 describes. (Amended with #184: epic #169 implemented this ADR, so that is no longer the case. The Settings in the first two tiers resolve env, then stored, then default, and the License Key can be set in Settings › Plugins, with `OPENTERMINAL_LICENSE_KEY` still winning when set.)
