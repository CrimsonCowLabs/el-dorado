# Robinhood Agentic Trading MCP: facts the Robinhood Plugin will rely on

Research notes behind the Robinhood Plugin (#120). Its only route is Robinhood's official Agentic Trading MCP server, never the private `api.robinhood.com` endpoints. This file starts with the read-only check script (#121). The findings of its first live run, the spike (#122), go under "Findings" once someone has run it.

## What Robinhood publishes

- The MCP endpoint is **`https://agent.robinhood.com/mcp/trading`** (Streamable HTTP). Robinhood lists "localhost" among the platforms that connect with the same link and "follow the authentication steps". ([Agentic trading overview](https://robinhood.com/us/en/support/articles/agentic-trading-overview/#ConnectyourAIagent), read 2026-12-18)
- While signing in, the user is asked to open a dedicated **MCP account**, a self-directed individual investing account that counts toward the 10-account limit. An agent can only trade with funds in that account. (same article)
- The article says nothing about the OAuth flow, redirect URIs, rate limits, whether quotes are real-time, or how to disconnect an agent from Robinhood's side. Its only advice is to "disconnect and reconnect the Robinhood Trading MCP" on the AI platform when something goes wrong. Each of these is for the spike to find out.

## The check script (#121)

`plugins/robinhood/probe/cli.js` is a read-only MCP client, built with `@modelcontextprotocol/sdk`, that signs in to the MCP server and records what it offers. It is not a Plugin yet: nothing in `eldorado.config.json` or `eldorado.batteries.json` names it. Its tests run it against a fake MCP server (`plugins/robinhood/testing/fakeRobinhood.js`). Don't run it against Robinhood except as the maintainer, with your own account.

### Modes

Run these from the repo root after `npm ci`, with Node 20.12 or later:

```sh
node plugins/robinhood/probe/cli.js sign-in            # opens Robinhood's sign-in page; callback on http://localhost:8765/callback
node plugins/robinhood/probe/cli.js check              # refreshes the token (or signs in), then records
node plugins/robinhood/probe/cli.js redirect-matrix --lan-host mybox.lan --public-url https://eldorado.example.com
node plugins/robinhood/probe/cli.js redact             # redacted shapes of the latest check record
```

`--port N` changes the callback's port (`sign-in`, `check`, `redirect-matrix`). The script takes no other options. Each run prints the file it wrote, or why it failed, and exits 0, 1 on failure or 2 on a wrong argument.

- **`sign-in`** discovers the authorization server from the MCP server's protected-resource metadata. It registers a public client named **El Dorado** by dynamic client registration (`token_endpoint_auth_method: none`, grants `authorization_code` and `refresh_token`, redirect URI `http://localhost:<port>/callback`). Then it opens the authorize page in the browser with PKCE S256 and a `state`, and waits up to five minutes for the callback on localhost, listening on both 127.0.0.1 and ::1, since a browser may reach `localhost` either way. If no browser opens, open the printed URL by hand on the same machine.
- **`check`** refreshes the stored token first, on every run. If there is no token, or Robinhood refuses the refresh token, it signs in as above. Then it connects and records:
  - the full `tools/list` (every page): names, descriptions, input schemas and annotations, plus the guard's verdict on each tool;
  - quotes for SPY and AAPL, with every timestamp in the answer compared with the local clock (`behindLocalClockSeconds`);
  - SPY's historical prices at every interval the tool lists, then at every `bounds`/session value it lists with one intraday interval (5-minute when offered), and the Market Sessions the bars fall in by the market calendar (`coversExtended`, `coversOvernight`). A required start time is set per interval to stay well under Robinhood's 5,000-bar cap, with a fifth of the range for bounds wider than the regular session;
  - SPY's option chain, the nearest expiry in it, that expiry's call contracts, and whether greeks come in the chain, the contracts, an option market-data tool, or a quote for the contract's OCC symbol;
  - accounts, then balances and positions for every account (up to ten), to see their shapes.
- **`redirect-matrix`** registers one client for each candidate redirect URI and records whether Robinhood accepted the registration and, if it did, the authorize URL to open by hand to see whether the authorize page takes it too. The candidates are `http://localhost:<port>/callback`, `http://127.0.0.1:<port>/callback`, `http://<LAN host>:<port>/callback` (`--lan-host`, by default this machine's `<hostname>.local`) and `<public URL>/callback` (`--public-url`, tried only when given). It saves no tokens and calls no tool.
- **`redact [record.json]`** writes the redacted shapes of the latest `check` record, or of the one named, to `data/probe/robinhood/redacted/`. That output is what may be copied into this file.

### Finding the tools: the allowlist

Robinhood's tool names aren't known until the first `tools/list`, so the script doesn't assume any. It matches each thing it records to a tool by words in the tool's name and description (`probe/discover.js`). Crypto, index, order-book and option tools never stand in for stock quotes or positions. It fills the tool's arguments from the input schema by property name (`symbol(s)`, `start_time`, `interval`, `span`, `bounds`, `expiration_date(s)`, `account_number`, an option `id`), and skips a call whose required property it can't fill. Intervals and `bounds` are read from the schema's `enum`, or, as Robinhood does, from the values its description lists (`Intraday: 15second, …` or `One of 'regular', 'extended', …`); with neither, one call is made without them. The option chain is asked for by symbol alone. If Robinhood's tools want something else (an interval listed only in a description, a chain tool that needs an expiration first), adjust `probe/discover.js` and `probe/checks.js` during the spike.

Only allowlisted tools are matched. The allowlist is `data/probe/robinhood/allowlist.json`, `{"tools": ["name", ...]}`, written by the maintainer. The first `check` finds no allowlist, so it records `tools/list`, calls nothing, and writes `allowlist.suggested.json`: the read-only tools the heuristics would use, with the purpose each would serve. Compare the suggestion with `tools/list` in the record, save the tools you're willing to call as `allowlist.json`, then run `check` again. The `mapping` in each record shows which tool served which purpose.

### The guard

The guard is deny by default (`probe/guard.js`). Every request, the OAuth calls included, goes through one guarded fetch:

- It sends HTTPS to `robinhood.com` and its subdomains only. It never reaches `api.robinhood.com`, except an OAuth path (`/oauth/`, `/oauth2/`) in case Robinhood's authorization server metadata names one there.
- Each JSON-RPC message to the MCP server is read from the request body itself. Only `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call` and `notifications/cancelled` are sent.
- A `tools/call` is sent only if the tool is on the allowlist, **and** the guard's own reading of `tools/list` annotates it `readOnlyHint: true` (and not `destructiveHint`).
- A tool that may place, replace or cancel an order is refused whatever the allowlist and annotations say. That is any tool with a word in its name (split at `_`, `-`, `.` and camelCase) such as `order(s)`, `trade(s)`, `buy`, `sell`, `cancel`, `replace`, `place`, `submit`, `execute`, `transfer`, `withdraw` or `deposit`, or whose description says it places, submits, cancels, replaces or modifies an order. So reading orders (`get_orders`) waits for the order tickets. A `trading_` prefix or `marketplace` isn't an order word.
- No argument, environment variable or setting turns any of this off. The guard takes no options, and the command line refuses any option it doesn't know.

### Pacing and rate limits

Robinhood publishes no rate limits, so the script sends about one request a second and never runs a stress test. Every 429 is recorded in `rateLimits.status429`, and so is every response header naming a rate limit, `Retry-After`, throttling or a quota, in `rateLimits.headers`. After a 429 the next request waits as long as `Retry-After` asks (10 seconds without one, at most 60). The refused call isn't retried; the run records its error and goes on.

### Where things are kept

Everything is under `data/probe/robinhood/`, which is gitignored (`data/probe/`):

| File | What |
| --- | --- |
| `oauth.json` | the registered client and the tokens (access and **refresh token**), mode 0600 in a 0700 folder |
| `allowlist.json` | the tools you allow, written by you |
| `allowlist.suggested.json` | the suggestion the first `check` writes |
| `check/<UTC time>.json` | one record per run, mode 0600: raw answers, **account numbers, balances and positions included** |
| `redirect-matrix/<UTC time>.json` | the matrix |
| `redacted/<UTC time>.json` | shapes for this file |

Records never hold a token or a request body. An OAuth response's token fields and the `code` and `code_verifier` are blanked. Only error answers and client registrations keep their bodies in the HTTP log.

The redacted shapes keep the tools verbatim and each answer's field names and value types (`"string (decimal)"`, `"string (date-time)"`, an array as its first item's shape), never its values. Then every account number, and every number or string holding a digit read from an accounts, balances or positions answer, is cut out of whatever is left, even inside a longer string. Plain words such as `margin` are kept. The numbers in an error from those calls are cut out too, and a 429 keeps only its status and headers, not its body. Read the output before copying it here anyway.

### Revoking the sign-in

- **On this machine:** delete `data/probe/robinhood/oauth.json`. The next run signs in again.
- **At Robinhood:** Robinhood's article gives no menu path for disconnecting an agent (see above). Robinhood's registration answers every client with one shared client named **Robinhood Trading**, whatever name the script sends (seen in the spike's redirect matrix), so look for that rather than **El Dorado** in the Robinhood app or website, or for the agent connection on the MCP account, and disconnect it there. Record the real path here during the spike (#122). Until then, Robinhood Support can end it. The MCP account itself can stay unfunded: nothing in this script trades.

## Findings

None yet: the spike (#122) runs `redirect-matrix` and `check` with the maintainer's account and records here the real `tools/list`, the redirect URIs Robinhood accepts, any rate limits seen, bar intervals and sessions, option chains and greeks, and whether quotes are real-time.
