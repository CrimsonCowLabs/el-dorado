# @crimsoncowlabs/el-dorado-plugin-api

The Plugin API of [El Dorado](https://github.com/CrimsonCowLabs/el-dorado), a self-hosted market terminal. A plugin is an npm package that adds widgets, a page, AI tools, server routes, Market Data Sources, Brokers, chart Indicators and Chart Overlays to the app. This package is what a plugin builds against:

- **`@crimsoncowlabs/el-dorado-plugin-api`**: the types of everything a plugin is given and may register, the version constants `PLUGIN_API_VERSION` and `PLUGIN_API_MAJOR`, and the lists of values the contracts allow, such as `BROKER_ORDER_TYPES`.
- **`@crimsoncowlabs/el-dorado-plugin-api/loader`**: the helpers the API server and the web app share to read the `plugins` config and check a plugin's manifest. Plugins don't need it.
- **`@crimsoncowlabs/el-dorado-plugin-api/testing`**: a fake `ServerPluginApi` for a plugin's own tests (2.12.0). See [Test a server entry](#test-a-server-entry).

It is plain JavaScript with hand-written types, has no dependencies, and contains no licensing code. Its typecheck holds each runtime file to its types: an export, a constant's value, a list's members or a function's signature that differs between the two fails it.

## Target a major version

A plugin declares the Plugin API **major** it was built for as `eldorado.pluginApi` in its `package.json`, and peer-depends on this package:

```json
{
  "name": "el-dorado-plugin-foo",
  "version": "1.0.0",
  "type": "module",
  "eldorado": { "id": "foo", "pluginApi": 2 },
  "exports": { "./server": "./server.js", "./web": "./web.js" },
  "peerDependencies": {
    "@crimsoncowlabs/el-dorado-plugin-api": "^2.0.0"
  },
  "devDependencies": {
    "@crimsoncowlabs/el-dorado-plugin-api": "^2.11.0",
    "@types/react": "^19.0.0"
  }
}
```

- `eldorado.id` is lower-case letters, digits and dashes. The plugin's routes are mounted at `/api/plugins/<id>`.
- `eldorado.pluginApi` is a whole number, never a range or a full version.
- It is a peer dependency because the app provides the package. The dev dependency is the version you typecheck against.
- The web entry's types use React's, so a plugin needs `@types/react` 19 or later to typecheck, even one with only a server entry (unless it sets `skipLibCheck`).

Each entry has a default export of the matching type:

```ts
import type { ServerPluginEntry } from "@crimsoncowlabs/el-dorado-plugin-api";

const register: ServerPluginEntry = (api) => {
  api.registerRouter((req, res) => res.json({ hello: "world" }));
};
export default register;
```

A web entry can also add one page with `registerPage` (2.12.0). It is served at `/p/<plugin id>` and every path below it, and its component is given that rest of the path, the query, and `href`, `navigate` and `Link` to move between its own views:

```tsx
import type { PluginPageProps, WebPluginEntry } from "@crimsoncowlabs/el-dorado-plugin-api";

function FooPage({ path, query, Link }: PluginPageProps) {
  if (path[0] === "item") return <p>Item {path[1]}, sorted by {query.get("sort") ?? "name"}. <Link to="/">All items</Link></p>;
  return <Link to="/item/42?sort=date">Item 42</Link>; // /p/foo/item/42?sort=date
}

const register: WebPluginEntry = (api) => {
  api.registerPage?.({ label: "Foo", component: FooPage });
};
export default register;
```

A web entry can also read a symbol's daily Price Bars with `dailyPriceBars` (2.12.0): its whole history, or from a date, one bar per trading day and split-adjusted throughout. Calls are queued, so a plugin can ask for a whole watchlist at once. The answer never rejects, and says apart a symbol with no price data from providers that failed:

```ts
const result = await api.dailyPriceBars?.("AAPL", { from: "2016-03-15" });
if (result?.status === "ok") console.log(result.bars[0].close); // AAPL's close on 2016-03-15
else if (result?.status === "no_price_data") console.log("no such symbol");
else if (result) console.log("try again later:", result.message);
```

A server entry can also keep files between restarts in its own Plugin data directory, `DATA_DIR/plugins/<plugin id>`, with `dataDir` (2.12.0). The first call makes it. It is per plugin, not per User, so keep each User's data apart yourself, by `actingUserId()`. The core never deletes it, not even when the plugin is switched off or removed:

```js
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const register = (api) => {
  const file = join(api.dataDir(), "state.json"); // DATA_DIR/plugins/foo/state.json
  let state;
  try { state = JSON.parse(readFileSync(file, "utf8")); } catch { state = { starts: 0 }; }
  writeFileSync(file, JSON.stringify({ starts: state.starts + 1 }));
};
export default register;
```

A server entry can also add an Indicator to the chart with `registerIndicator` (2.12.0): its name, parameters with defaults, outputs, whether it draws over the price (`placement: "price"`) or in a pane of its own (`"pane"`), how many bars it looks back, and its calculation over Price Bars. The chart's Indicators dialog lists it while the plugin is switched on, as `<plugin id>:<id>`, and the User adds copies with their own parameters and colours. The core calculates it on the server, for the chart and for its own use (a Price Alert, say), so both see the same values; the chart asks again for the still-forming bar on each live tick. `calculate` answers, for each output's key, one value per bar, or `null` where it has none; it may be async. A definition that isn't the shape fails the plugin, with one log line:

```js
const register = (api) => {
  api.registerIndicator({
    id: "momentum",
    name: "Momentum",
    placement: "pane",
    parameters: [{ key: "length", label: "Length", type: "integer", default: 10, min: 1 }],
    outputs: [{ key: "momentum", label: "Momentum", color: "#4fc3f7" }],
    lookback: (params) => params.length, // the chart loads this many bars before its first, up to 200
    calculate: ({ bars, params }) => ({
      momentum: bars.map((bar, i) => (i >= params.length ? bar.close - bars[i - params.length].close : null)),
    }),
  });
};
export default register;
```

A histogram output (`kind: "histogram"`) may also give a `negativeColor` for its bars below zero; a `dots` output is drawn as a dot at each value with no line, as Parabolic SAR is; and a line breaks where it has no value. `fills` shade the area between two outputs, in `negativeColor` (when given) where `from` is below `to`, and `ahead(params)` says how many bars past the last bar the values reach, so `calculate` answers that many more for each output, drawn a Bar Interval apart after the last bar (#163). Ichimoku's cloud uses both:

```js
fills: [{ key: "cloud", label: "Cloud", from: "span_a", to: "span_b", color: "#43a047", negativeColor: "#f44336" }],
ahead: (params) => params.displacement - 1, // up to 500
```

A parameter's `lessThan` names another parameter it must be less than, as MACD's fast length is its slow one's: the dialog won't save a value equal to or above it, and the core won't calculate with one (#174).

`anchor`, the third field `calculate` is given, is the index of the Chart Window's first bar, for an Indicator anchored there, as VWAP is. `INDICATOR_PLACEMENTS`, `INDICATOR_PARAMETER_TYPES` and `INDICATOR_OUTPUT_KINDS` list the values each field allows.

A server entry can also mark events on the chart with `registerChartOverlay` (2.12.0): a Chart Overlay, such as the core's earnings dates and insider and Congress trades. Its `events({ symbol })` answers the symbol's events, each with a `date` (a trading day, `YYYY-MM-DD`) or a `time` (UTC epoch seconds), a `title` and optional `details` lines, and optionally its own one- or two-character `label` and `color`; it may be async, and runs for the User whose chart asked. The chart's Overlays menu lists it while the plugin is switched on, as `<plugin id>:<id>`, and the User turns it on and off per chart widget. Each event is a marker at its bar, at every Bar Interval, showing its title and details on hover or tap. A definition that isn't the shape fails the plugin, with one log line; an answer that isn't a list of events is an error beside the Overlay's name in the menu:

```js
const register = (api) => {
  api.registerChartOverlay({
    id: "splits",
    name: "Splits",
    label: "S",
    color: "#4fc3f7",
    events: async ({ symbol }) => [{ date: "2024-06-10", title: `${symbol} split 10 for 1`, details: ["Ex-date 10 June 2024"] }],
  });
};
export default register;
```

A Chart Overlay can draw price levels instead of marking events (2.12.0): give it `levels` in place of `events`, and the `parts` the User switches on and off. `levels({ symbol, choice })` answers `lines` at a price and `bands` reaching `halfWidth` above and below the last close the chart shows, each naming its part, a `title` and optionally its own `color`, and `histograms` drawn out from the price pane's right edge as the Volume Profile is, each a `title`, up to four `series` (`{ name, color }`) and `rows` of `{ price, values }`, one value per series, null where it isn't known, and `history`: past days, each line naming its part, optionally its `color`, and `points` of `{ date, price }`, one per trading day (YYYY-MM-DD), drawn as a step line behind the live levels with a gap for a day that has none. With a `choiceName` ("Expiry"), the answer also lists the `choices` the User can pick for the symbol and the `choice` it answered for; the next request names the one picked. `source` and `delayed` label where the levels came from, as an option chain's are, and `notes` (`{ part, text }`) say why a part has nothing to draw, shown while that part is on; a note's `part` may be a list of parts, and it shows once while any of them is on. The core's Options Levels are drawn this way:

```js
api.registerChartOverlay({
  id: "pivots",
  name: "Pivots",
  label: "P",
  color: "#ffd966",
  parts: [{ id: "pivot", name: "Pivot" }],
  levels: async ({ symbol }) => ({ lines: [{ part: "pivot", price: 101.5, title: "Pivot 101.50" }] }),
});
```

A server entry's Market Data Source, registered with `registerMarketDataSource`, must have `optionChains` (2.12.0): every source has it, alongside whichever of `quotes` and `priceBars` it serves. The core reads a symbol's chain for an expiry through the Market Data Source order like any other market data, so a Plugin's chain comes first and the free fallbacks, Nasdaq and Yahoo, serve it otherwise. A source that serves no chains, or not this symbol or expiry, answers null and the next is asked. The Options widget names the source a chain came from and whether it is delayed; a chain is labelled delayed, as Nasdaq's and Yahoo's are, unless it says `delayed: false`:

```js
const register = (api) => {
  api.registerMarketDataSource({
    quotes: async (symbols) => symbols.filter((s) => feed.has(s)).map((s) => ({ symbol: s, price: feed.last(s) })),
    optionChains: async ({ symbol, expiry }) => {
      const chain = feed.chain(symbol, expiry); // { symbol, underlyingPrice, expirationDates, expiration, calls, puts }
      return chain ? { ...chain, delayed: false } : null; // null: the next source serves it
    },
  });
};
export default register;
```

Node imports a server entry as it is, so ship it as JavaScript. [Writing a plugin](https://github.com/CrimsonCowLabs/el-dorado#writing-a-plugin) covers everything an entry can register, and [`plugins/example`](https://github.com/CrimsonCowLabs/el-dorado/tree/main/plugins/example) is a working plugin.

## Test a server entry

`fakeServerPluginApi` from `@crimsoncowlabs/el-dorado-plugin-api/testing` (2.12.0) is a fake of what the core hands a server entry. It implements the whole `ServerPluginApi` and this package's typecheck holds it to the interface, so it gains every member the interface gains, in the same version: a plugin's tests run against the contract the core really gives, not a hand-rolled fake that has fallen behind. Pass its `api` to your entry, then read back what the entry registered. It works with any test runner, under Node only:

```js
import { afterEach, expect, test } from "vitest"; // or node:test, or any other
import { cleanupFakeServerPluginApis, fakeServerPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api/testing";
import register from "./server.js";

afterEach(cleanupFakeServerPluginApis); // removes each fake's temporary data directory

test("its AI tool greets each User by their own name", async () => {
  const fake = fakeServerPluginApi({ pluginId: "foo", userSettings: { 2: { name: "Bea" } } });
  await register(fake.api);
  const [greet] = fake.aiTools;
  expect(await fake.runAs(2, () => greet.run({}))).toEqual({ greeting: "Hello, Bea" });
});
```

- **Registrations** are kept, in order, in `routers`, `aiTools`, `settingDefinitions`, `marketDataSources`, `brokers`, `connectionChecks`, `setupSteps`, `userRemovedListeners`, `indicators`, `chartOverlays`, `hostedApiClients` and `tradingApis`, and each `reportConnectionStatus` in `connectionReports`, with whose it is. The fake doesn't check them as the core's loader does.
- **Settings** come from `settings` (by key), and a `perUser` Setting's from `userSettings` (by User id, then key), else the default, as in the core: a read for no User has the default too. Both are read live, so a test can change them between calls; `setSetting` writes to them, and refuses what the core refuses. `{ server: true }` is the first Admin, `firstAdminId` (1 by default).
- **The acting User** is `actingUserId` (none by default) until `actAs(userId)` changes it, and `userId` inside `runAs(userId, run)` and the work `run` starts, as with the core. `removeUser(userId)` deletes a User's `userSettings` and tells every `onUserRemoved` listener.
- **`dataDir()`** makes a temporary directory of its own the first time, never the real `DATA_DIR`. `cleanup()` removes it, and `cleanupFakeServerPluginApis()` removes every fake's; any left are removed when the process exits. Give `dataDir` to start a plugin again over a directory you keep.
- **The hosted API** answers each call with `hostedApi(call)`, else `missing-key`, and keeps the calls in `hostedApiCalls`. **Trading** refuses with `no_trade_grant`, but for the methods `trading` gives.
- `api` is a plain object, so delete or replace a member to play an older core. Without `actingUserId`, it is a core before 2.6.0, which ignored `perUser`, and every Setting comes from `settings`.

## Versioning

The Plugin API has its own semver, `pluginApi`, separate from the app's version. This package's version is that version.

- **Major**: a breaking change to the surface, to this package's name or to the manifest. The core refuses a plugin that declares a different major: it logs one line naming the plugin and both versions, and keeps running without it.
- **Minor**: an addition. A plugin built for 2.0 loads under every later 2.x.
- **Patch**: a fix that changes nothing a plugin builds against.

The core checks only the major, so a plugin can meet a core with an older minor than the one it was built with. To keep working there, check for a newer method before calling it, for example `api.registerSetupSteps?.([...])`.

## Version history

| Version | What changed |
|---|---|
| 2.0.0 | The package and the manifest field took their El Dorado names. A plugin built for 1.x is refused until it uses both. |
| 2.1.0 | The trading refusal `preview_warnings`. |
| 2.2.0 | `reportConnectionStatus`: a plugin reports its connection at any time. |
| 2.3.0 | `send` on the hosted-API client, for writes. |
| 2.4.0 | `required` and `helpUrl` on a Plugin Setting, and `registerSetupSteps`. |
| 2.5.0 | `accountType` on a Broker's account. |
| 2.6.0 | Per-user Plugin Settings (`perUser`), `actingUserId()`, and the User an AI tool runs for. |
| 2.7.0 | `onUserRemoved`. |
| 2.8.0 | Sign-in through a plugin's own routes: `managed` Plugin Settings, `setSetting`, a setup step's `action`, and the web app's `/callback`. |
| 2.9.0 | A Broker may declare no order types, and then takes no orders. An older core fails such a plugin. |
| 2.10.0 | `reportConnectionStatus` can name whose connection it is. |
| 2.11.0 | A Broker can say that an order waits for the user's approval, add notes to an Order Preview, and say that it can't replace orders. |
| 2.12.0 | `registerPage`: a web entry adds a page, served at `/p/<plugin id>` with a TopBar tab and a Command Palette command. `dailyPriceBars`: a web entry reads a symbol's daily Price Bars for its whole history, or from a date. `dataDir`: a server entry gets its own data directory, `DATA_DIR/plugins/<plugin id>`. The `testing` entry point: a fake `ServerPluginApi` for a plugin's tests. A Market Data Source is asked for 1m Price Bars too. `registerIndicator`: a server entry adds a chart Indicator, which the core calculates on the server, drawn as lines, histograms or dots, with fills between two of its outputs, values past the last bar, and a parameter that must be less than another. `registerChartOverlay`: a server entry marks events on the chart at their time, with details on hover or tap, or draws price levels, bands, right-edge histograms and past days' step lines in parts the User switches on and off. A Market Data Source must have `optionChains`, and a chain can say it is real-time (`delayed: false`). |

The Plugin API entry in [CONTEXT.md](https://github.com/CrimsonCowLabs/el-dorado/blob/main/CONTEXT.md) has the same history with the issue behind each version, and the header of `index.d.ts` describes each addition in more detail.

## Releasing

For maintainers of El Dorado. Pushing a `plugin-api-vX.Y.Z` tag publishes this package, and only this package, to npm. App releases and other tags never do.

1. Bump `version` in this folder's `package.json` and `PLUGIN_API_VERSION` in `index.js` and `index.d.ts` together (typecheck fails when the two differ), and run `npm install` at the repo root to update the lockfile. Add the version to the history above and to the Plugin API entry in `CONTEXT.md`, and update the tests that name the current version (`npm test` finds them). Merge that to `main`.
2. Tag the merged commit on `main` and push the tag:

   ```sh
   git switch main && git pull
   git tag plugin-api-vX.Y.Z
   git push origin plugin-api-vX.Y.Z
   ```

The tag starts [`release-plugin-api.yml`](https://github.com/CrimsonCowLabs/el-dorado/blob/main/.github/workflows/release-plugin-api.yml). It refuses to publish when the tag's version isn't both the manifest's and `PLUGIN_API_VERSION`, when that version is already on npm, or when this package's tests, typecheck or tarball check fail. It publishes with npm trusted publishing, so there is no npm token, and npm shows the version's provenance. A prerelease such as `plugin-api-vX.Y.Z-rc.0` is published under the `next` dist-tag, not `latest`.

### The first release

npm sets up a trusted publisher per package, so the package has to be on npm before the workflow can publish it. The first version is therefore published by hand, from a clean checkout and without provenance, in one of two ways:

- **As 2.11.0**: run `npm publish --access public` in this folder. The workflow then publishes from the next version on, and refuses a `plugin-api-v2.11.0` tag. A trusted publisher that publishes nothing within 2 days expires, so set it up when that next version is ready.
- **As a placeholder, 2.11.0-rc.0**: set the manifest's `version` to `2.11.0-rc.0` in that checkout without committing it, and run `npm publish --access public --tag next` in this folder. Once the trusted publisher is set up, and within 2 days, pushing `plugin-api-v2.11.0` publishes 2.11.0 with provenance.

[#142](https://github.com/CrimsonCowLabs/el-dorado/issues/142) has the npm and GitHub settings this needs. The trusted publisher must be allowed to run `npm publish`: by default npm allows only `npm stage publish`.

## License

MIT
