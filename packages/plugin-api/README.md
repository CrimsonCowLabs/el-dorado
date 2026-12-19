# @crimsoncowlabs/el-dorado-plugin-api

The Plugin API of [El Dorado](https://github.com/CrimsonCowLabs/el-dorado), a self-hosted market terminal. A plugin is an npm package that adds widgets, AI tools, server routes, Market Data Sources and Brokers to the app. This package is what a plugin builds against:

- **`@crimsoncowlabs/el-dorado-plugin-api`**: the types of everything a plugin is given and may register, the version constants `PLUGIN_API_VERSION` and `PLUGIN_API_MAJOR`, and the lists of values the contracts allow, such as `BROKER_ORDER_TYPES`.
- **`@crimsoncowlabs/el-dorado-plugin-api/loader`**: the helpers the API server and the web app share to read the `plugins` config and check a plugin's manifest. Plugins don't need it.

It is plain JavaScript with hand-written types, has no dependencies, and contains no licensing code.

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

Node imports a server entry as it is, so ship it as JavaScript. [Writing a plugin](https://github.com/CrimsonCowLabs/el-dorado#writing-a-plugin) covers everything an entry can register, and [`plugins/example`](https://github.com/CrimsonCowLabs/el-dorado/tree/main/plugins/example) is a working plugin.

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

The Plugin API entry in [CONTEXT.md](https://github.com/CrimsonCowLabs/el-dorado/blob/main/CONTEXT.md) has the same history with the issue behind each version, and the header of `index.d.ts` describes each addition in more detail.

## License

MIT
