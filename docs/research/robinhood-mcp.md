# Robinhood Agentic Trading MCP: facts the Robinhood Plugin will rely on

Research notes behind the Robinhood Plugin (#120). Its only route is Robinhood's official Agentic Trading MCP server, never the private `api.robinhood.com` endpoints. This file starts with the check script (#121). The findings of its first live run, the spike (#122), go under "Findings" once someone has run it.

## What Robinhood publishes

- The MCP endpoint is **`https://agent.robinhood.com/mcp/trading`** (Streamable HTTP). Robinhood lists "localhost" among the platforms that connect with the same link and "follow the authentication steps". ([Agentic trading overview](https://robinhood.com/us/en/support/articles/agentic-trading-overview/#ConnectyourAIagent), read 2026-12-18)
- While signing in, the user is asked to open a dedicated **MCP account**, a self-directed individual investing account that counts toward the 10-account limit. An agent can only trade with funds in that account. (same article)
- The article says nothing about the OAuth flow, redirect URIs, rate limits, whether quotes are real-time, or how to disconnect an agent from Robinhood's side. Its only advice is to "disconnect and reconnect the Robinhood Trading MCP" on the AI platform when something goes wrong. Each of these is for the spike to find out.

## The check script (#121)

`plugins/robinhood/probe/cli.js` is an MCP client, read-only in every mode but `order`, built with `@modelcontextprotocol/sdk`, that signs in to the MCP server and records what it offers. It is apart from the Plugin in the same folder (#124), which never runs it, though the two register with Robinhood alike (`plugins/robinhood/oauth.js`). Its tests run it against a fake MCP server (`plugins/robinhood/testing/fakeRobinhood.js`). Don't run it against Robinhood except as the maintainer, with your own account.

### Modes

Run these from the repo root after `npm ci`, with Node 20.12 or later:

```sh
node plugins/robinhood/probe/cli.js sign-in            # opens Robinhood's sign-in page; callback on http://localhost:8765/callback
node plugins/robinhood/probe/cli.js check              # refreshes the token (or signs in), then records
node plugins/robinhood/probe/cli.js redirect-matrix --lan-host mybox.lan --public-url https://eldorado.example.com
node plugins/robinhood/probe/cli.js redact             # redacted shapes of the latest check record
node plugins/robinhood/probe/cli.js order --place-real-order   # REAL ORDER: see "The order mode"
```

`--port N` changes the callback's port (every mode but `redact`). But for `order`'s, the script takes no other options. Each run prints the file it wrote, or why it failed, and exits 0, 1 on failure or 2 on a wrong argument.

- **`sign-in`** discovers the authorization server from the MCP server's protected-resource metadata. It registers a public client named **El Dorado** by dynamic client registration (`token_endpoint_auth_method: none`, grants `authorization_code` and `refresh_token`, redirect URI `http://localhost:<port>/callback`). Then it opens the authorize page in the browser with PKCE S256 and a `state`, and waits up to five minutes for the callback on localhost, listening on both 127.0.0.1 and ::1, since a browser may reach `localhost` either way. If no browser opens, open the printed URL by hand on the same machine.
- **`check`** refreshes the stored token first, on every run. If there is no token, or Robinhood refuses the refresh token, it signs in as above. Then it connects and records:
  - the full `tools/list` (every page): names, descriptions, input schemas and annotations, plus the guard's verdict on each tool;
  - quotes for SPY and AAPL, with every timestamp in the answer compared with the local clock (`behindLocalClockSeconds`);
  - SPY's historical prices at every interval the tool lists, then at every `bounds`/session value it lists with one intraday interval (5-minute when offered), and the Market Sessions the bars fall in by the market calendar (`coversExtended`, `coversOvernight`). A required start time is set per interval to stay well under Robinhood's 5,000-bar cap, with a fifth of the range for bounds wider than the regular session;
  - SPY's option chain, the nearest expiry in it, that expiry's call contracts, and whether greeks (asked of the contract nearest the money) come in the chain, the contracts, an option market-data tool, or a quote for the contract's OCC symbol;
  - accounts, then balances and positions for every account (up to ten), to see their shapes.
- **`redirect-matrix`** registers one client for each candidate redirect URI and records whether Robinhood accepted the registration and, if it did, the authorize URL to open by hand to see whether the authorize page takes it too. The candidates are `http://localhost:<port>/callback`, `http://127.0.0.1:<port>/callback`, `http://<LAN host>:<port>/callback` (`--lan-host`, by default this machine's `<hostname>.local`) and `<public URL>/callback` (`--public-url`, tried only when given). It saves no tokens and calls no tool.
- **`redact [record.json]`** writes the redacted shapes of the latest `check` record, or of the one named, to `data/probe/robinhood/redacted/`. That output is what may be copied into this file.

### The order mode (#130, #131)

**This places a real order with real money.** Only the maintainer runs it, once, as part of the live check (#135). An agent never does.

```sh
node plugins/robinhood/probe/cli.js order --place-real-order [--symbol F] [--port N]            # one share
node plugins/robinhood/probe/cli.js order --place-real-order --option [--symbol F] [--port N]   # one option contract (#131)
```

Without `--place-real-order` it does nothing and exits 2. With it, the script:

1. finds the one account with `agentic_allowed: true`, and the stock's last price (Ford, `F`, unless `--symbol` names another);
2. settles on a limit order to buy **1 share at 70% of that price**, for the day and the regular session only. It stops if that limit isn't between $1 and $20;
3. has Robinhood review it, prints every alert, and notes the orders already there, which it never touches;
4. places it, then cancels it at once and reads it until Robinhood says it is cancelled, asking again every few looks. If the order waits for approval, it says so and withdraws it: **don't approve it**.

With `--option` it does the same with **one option contract on that stock**, in place of steps 2 and 4's share. It needs options level 2. It takes the first expiration at least 7 days away, and among the 20 calls nearest the stock's price the nearest one whose bid is at least 20 times the smallest price the contract can have ($0.01, or $0.05 for some). The order is a limit to buy to open 1 contract at that smallest price, so $1 or $5 in all. It stops when no contract has such a bid, as when the market is closed, or when the order would cost more than **$25, multiplier included**. Run it in regular hours.

It sends the order once. If the answer is lost, it looks for the order by its terms rather than send it again. Ctrl-C doesn't end it before it has cleaned up; only killing the process (`kill -9`) or losing the machine does, so then look in the Robinhood app. It exits 0 only when the order is confirmed gone. **If it prints `WARNING`, open the Robinhood app**: the order may still be working, or it filled. A run takes about 15 seconds, and up to three minutes when something is wrong. Its record, `data/probe/robinhood/order/<UTC time>.json`, holds the calls and the raw answers, account number included.

It has its own guard (`probe/orderGuard.js`), which opens only `get_accounts`, `get_equity_quotes`, `review_equity_order`, `place_equity_order`, `cancel_equity_order`, `get_equity_orders`, `get_trade_approvals` and `decline_trade_approval`. A place must be exactly the order settled on, and goes out a second time only right after a 401, when Robinhood can't have taken it. A cancel or a withdrawal must be of this run's own order. A run with `--option` opens the option tools in place of the stock ones (`review_option_order`, `place_option_order`, `cancel_option_order`, `get_option_orders`), and `get_option_chains`, `get_option_instruments` and `get_option_quotes` to find the contract; neither run can use the other's.

### Finding the tools: the allowlist

Robinhood's tool names aren't known until the first `tools/list`, so the script doesn't assume any. It matches each thing it records to a tool by words in the tool's name and description (`probe/discover.js`). Crypto, index, order-book and option tools never stand in for stock quotes or positions. It fills the tool's arguments from the input schema by property name (`symbol(s)`, `start_time`, `interval`, `span`, `bounds`, `expiration_date(s)`, `account_number`, an option `id`), and skips a call whose required property it can't fill. Intervals and `bounds` are read from the schema's `enum`, or, as Robinhood does, from the values its description lists (`Intraday: 15second, …` or `One of 'regular', 'extended', …`); with neither, one call is made without them. The option chain is asked for by symbol alone. If Robinhood's tools want something else (an interval listed only in a description, a chain tool that needs an expiration first), adjust `probe/discover.js` and `probe/checks.js` during the spike.

Only allowlisted tools are matched. The allowlist is `data/probe/robinhood/allowlist.json`, `{"tools": ["name", ...]}`, written by the maintainer. The first `check` finds no allowlist, so it records `tools/list`, calls nothing, and writes `allowlist.suggested.json`: the read-only tools the heuristics would use, with the purpose each would serve. Compare the suggestion with `tools/list` in the record, save the tools you're willing to call as `allowlist.json`, then run `check` again. The `mapping` in each record shows which tool served which purpose.

### The guard

The guard is deny by default (`probe/guard.js`). It covers every mode but `order`, which has its own (above). Every request, the OAuth calls included, goes through one guarded fetch:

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
| `order/<UTC time>.json` | one record per `order` run, mode 0600: the same, and the order |
| `redirect-matrix/<UTC time>.json` | the matrix |
| `redacted/<UTC time>.json` | shapes for this file |

Records never hold a token, and only an `order` record holds what was asked. An OAuth response's token fields and the `code` and `code_verifier` are blanked. Only error answers and client registrations keep their bodies in the HTTP log.

The redacted shapes keep the tools verbatim and each answer's field names and value types (`"string (decimal)"`, `"string (date-time)"`, an array as its first item's shape), never its values. Then every account number, and every number or string holding a digit read from an accounts, balances or positions answer, is cut out of whatever is left, even inside a longer string. Plain words such as `margin` are kept. The numbers in an error from those calls are cut out too, and a 429 keeps only its status and headers, not its body. Read the output before copying it here anyway.

### Revoking the sign-in

- **On this machine:** delete `data/probe/robinhood/oauth.json`. The next run signs in again.
- **At Robinhood:** Robinhood's article gives no menu path for disconnecting an agent (see above). Robinhood's registration answers every client with one shared client named **Robinhood Trading**, whatever name the script sends (seen in the spike's redirect matrix), so look for that rather than **El Dorado** in the Robinhood app or website, or for the agent connection on the MCP account, and disconnect it there. Record the real path here during the spike (#122). Until then, Robinhood Support can end it. The MCP account itself can stay unfunded, except for the `order` mode.

## The Plugin's sign-in (#124)

- **No MCP SDK at run time.** The batteries-included image copies a plugin's folder and installs no npm package for it, so the Plugin has its own small client (`mcp.js`, `oauth.js`, about 500 lines): discovery, registration, PKCE, refresh, the MCP handshake and `tools/call` over Streamable HTTP. The check script still uses the SDK, now a development dependency.
- **The redirect is `http://localhost:<port>/callback`**, on the web app's own port, so an SSH tunnel to that one port is enough. The spike confirmed this form with the check script's port 8765; the web app's port, usually 3000, hasn't been tried.
- **Calls** go through `client.js`: `asUser(userId).callTool(name, args)` for a User's Broker and `asFirstAdmin().callTool(name, args)` for market data, both answering the tool's `data`. Calls that share a sign-in share one refresh, since Robinhood may replace the refresh token each time.

## The Plugin's Broker (#125, #126)

`broker.js`, `accountData.js` and `fillData.js`; its orders are in the next section. No position or order has been seen live, so the points marked **unconfirmed** are read from the schemas and need checking on an account that holds something.

- **Accounts.** The id is `account_number`; a name shows only its last 4 digits. `individual`, `ira_traditional` and `ira_roth` have an Account Type here; any other type is left for the User to confirm. An account is left out only when `permanently_deactivated`.
- **Positions** follow every `next`. Any page that fails, or a position El Dorado can't read, fails the sync, and the last one stays on show.
- **Option contracts.** A position names its contract by `option_id` only, so strike and call/put come from `get_option_instruments` by `ids`, kept for an hour. That tool answers only `active` contracts unless asked, so `expired` and `inactive` are asked for the rest. A contract still not found fails the sync: El Dorado never guesses one.
- **An option's `average_price`** is described as a "signed cost basis per contract". It is taken as dollars for the whole contract and divided by `trade_value_multiplier`. **Unconfirmed.**
- **Marks** are the newest trade of `get_equity_quotes` and the `mark_price` of `get_option_quotes`. They are left out when they fail, or haven't come 3.5 seconds into a sync (the core allows 5).
- **Pacing.** A sign-in has at most 4 calls under way at once. After a 429, its calls fail at once until Robinhood's `Retry-After` has passed (10 seconds without one, at most 60).
- **Account value.** A Portfolio's value and its Daily Valuation are its Positions plus `cash`, as for tastytrade. Crypto, futures, event contracts, mutual funds and fixed income aren't Positions here, so only Net Liq (`total_value`) counts them. Whether `cash` leaves out money held for open orders or as option collateral is **unconfirmed**: if it does, the value is short by that much.
- **Fills** are the executions of `get_equity_orders`, `get_option_orders` and the stock orders in `get_advanced_orders`, whatever the order's state, under their own ids. Stock and option orders are asked for by `updated_at_gte`, not `created_at_gte`, so an order that fills long after it was made is found. A page that fails, a fill El Dorado can't read, or an order that says it filled but lists no executions fails the import.
- **An option execution's `price`** is described as "per contract", but an order's `premium` as "price × quantity × multiplier", so it is taken as per share. **Unconfirmed** live, though other schemas say the same (see "Option orders" below).
- **Fees** come with a stock execution only. Neither an option order nor its executions has a fee field, so an option fill's fees are unknown.
- **What fills leave out.** Assignments, exercises, expirations, transfers, splits and dividends aren't orders, so they make no Transactions, as for tastytrade.
- **Advanced orders** (OCO and the like) are read from `get_advanced_orders` (#137). Whether `get_equity_orders` lists their stock orders too is **unconfirmed**, so a fill in both counts once, by its id. The tool filters only by when an order was made, and no limit is known on how long one can wait before it fills, so every import reads them all: one call for an account with none. A leg that comes without its order is asked for by `order_id` from `get_equity_orders`, and if it can't be read the import fails. A leg with no `order_id` isn't stock. In an OCO order, whose two legs are both stock, that fails the import, as fewer than two legs does; in any other it is logged and passed over, since a currency exchange (`fx_at_trade`) makes no Transaction. An option order there would have its fills only if `get_option_orders` lists it, which is **unconfirmed**.
- **Symbols.** Robinhood's `BRK.B` is `BRK-B` in El Dorado.

## The Plugin's orders (#130)

`orders.js` and `orderData.js`. This section is about stocks and ETFs; what differs for options is in the next. No order has been placed live, so all of it rests on the schemas until #135.

- **What it takes:** one Leg, whole shares, `market`, `limit`, `stop` and `stop_limit`, for the day or good-til-cancelled. A price finer than a cent ($0.0001 below $1) is refused, not rounded. Fractional and dollar orders and short sales are refused before anything is asked of Robinhood.
- **Sessions.** `core` is `regular_hours`. `early`+`core`+`late`, for limit orders, is `extended_hours`: Robinhood's [Set trading hours](https://robinhood.com/us/en/support/articles/24hour-market/) gives "Extended hours" as 07:00 to 20:00 ET, and its [disclosure](https://robinhood.com/us/en/support/articles/extendedhours-trading/) says such orders stand through the regular session too (both read 2026-12-18). It starts later than `early` does (04:00), which ADR-0013 allows, and the preview says so. **`all_day_hours` isn't offered:** it also works from 20:00 to 21:00 ET, and at weekends for some stocks, when El Dorado counts the market closed, so no set of sessions says what it does. An order placed elsewhere with it is listed in all four.
- **Only the MCP account.** `agentic_allowed` is read afresh in every preview, send and cancel, and `account_number` is in every call.
- **Selling** is checked against `shares_available_for_sells`, in the preview and just before the first send, so a sell never becomes a short sale.
- **`order_checks`** become the preview's warnings, whatever their type, so each must be acknowledged. Buying power and fees aren't in the answer.
- **Sending twice.** `ref_id` is the core's Client Order ID on every send, and a blank one is refused, since Robinhood then makes up its own. A lost answer leaves the outcome unknown, and the next send has the same `ref_id`. That Robinhood answers a repeated `ref_id` with the first order is the tool's word, **unconfirmed**. The answer isn't looked up by `ref_id`, since an approved order has its approval's id there.
- **When a refusal counts as one.** The tool's guide says an error means the order wasn't placed. The Broker says so only of an order it never sent before, and only when the words name a reason it knows (`plainlyRefused` in `orderData.js`, such as too little buying power); otherwise the outcome stays unknown. Robinhood's wording isn't published, so add to that list once real ones are seen.
- **Approval.** An order waiting for approval is listed under its approval's id. Cancelling it declines the approval (`decline_trade_approval`, whose answer isn't published, so the approval is read again). Once approved, the order is the one whose `ref_id` is the approval's id.
- **Cancelling** answers what the order is after it: `pending` while the cancel is under way, or `filled` if a fill came first. An order inside an OCO order is left to the Robinhood app.
- **Replacing** has no tool for stock orders, so El Dorado offers none. The option tools' descriptions name a `replace_option_order`, but it wasn't among the tools recorded.
- **Open orders** are `get_equity_orders` with `state_group: open`, the working stock orders inside `get_advanced_orders`, and the approvals still pending, whoever placed them. One in dollars whose shares aren't known can't be shown, and is logged.

## The Plugin's option orders (#131)

`optionOrders.js` and `optionOrderData.js`, for one contract. They are sent, retried, approved and cancelled by the same code as stock orders (`orders.js`), with the option tools. All of it rests on the schemas until #135.

- **Prices are per share**, as in El Dorado: 2.50 for a contract that costs $250. The order tools say "per contract", with the example `'1.50'`, but `get_option_instruments` describes its multiplier as "converting a per-contract price to a total dollar amount: price × quantity × this", an order's `premium` is "price × quantity × multiplier", and an approval's option prices are "per share and unsigned". The preview spells the whole cost out.
- **The contract** is found with `get_option_chains` and `get_option_instruments`, every page, by underlying, expiration, strike and type. Exactly one must match, on a standard chain, active, tradable and with a multiplier of 100. Adjusted contracts and index options are refused. It is found again just before sending, and must still be the one previewed. The review must echo its `option_id`.
- **Ticks.** A price off the contract's `min_ticks` is refused, not rounded.
- **Open or close.** The order ticket doesn't say which. A sell always closes. A buy closes when the account is short that contract, and opens otherwise; the preview says which, and that is what is sent. An order that doesn't say, sent after El Dorado restarted since its preview, is refused, since a close could have become an open.
- **A close** can't be for more than the position, less what is in closing orders that are open or wait for approval, or being exercised, assigned or expired.
- **Selling to open is refused, covered or not.** Level 2 allows covered calls and cash-secured puts, but nothing says Robinhood turns an uncovered one down: the review only reports it (`collateral.cash.infinite`, `uncovered_shares`), for the agent to warn about. Offer it once #135 has shown how a review and a place answer one. For the same reason El Dorado doesn't sell a long option on an underlying the account is short options in: it may be their cover.
- **Options level** 2 or above is needed, from `option_level`, or `user_option_level` where there is one (a revocable trust must have it), read afresh each time.
- **Types.** `market` and `stop` are for the day only, `stop` only to sell, with its stop below the ask. **Unconfirmed:** the review's guide says a stop triggers "when the underlying reaches stop_price", but the parameter is "per contract" and is held against the option's ask. El Dorado takes it for the option's price, and every preview with a stop warns of this. `limit` and `stop_limit` may be good til cancelled. Always `regular_hours`.
- **The last day.** A contract can't be opened once its `sellout_datetime` has passed, and the preview says when that is today. It can be closed until its trading ends.
- **The preview** has `order_checks` as warnings (spelled `alertType` here, not `alert_type`), `total_fee` as the fees, and the collateral as a note. Unlimited risk or uncovered shares are a warning, and refuse a sell.
- **An order's kind** isn't in its id, so a cancel asks `get_equity_orders`, then `get_option_orders`, then the approvals, and uses the tool of the one that has it, even if another couldn't be read.
- **Multi-leg orders** placed elsewhere are listed with their net price, and cancelled whole: `place_option_order` says `cancel_option_order` is how to cancel one. Placing them is #136. `regular_curb_hours` is shown as the core and late sessions, and `regular_curb_overnight_hours` as all of them, the nearest El Dorado has.

## The Plugin's quotes (#127)

`quotes.js`, with the first Admin's sign-in. It calls `get_equity_quotes` only when the core asks for quotes.

- **Pacing** (`marketDataCalls.js`, shared with the Price Bars and option chains below). One call at a time, each at least a second after the last one's answer, with up to 100 symbols (the tool names no limit). A quote is given again for 5 seconds before it is asked for anew. So market data takes at most one of the sign-in's four places, and about a call every 5 seconds for one screen.
- **After a 429** it asks nothing until Robinhood's pause is over and 30 seconds more, twice as long after each further one, so the Broker goes first. Any other failure holds it for 5 seconds, then twice as long each time, to a minute. Only a 429 or a refused sign-in holds the Price Bars and option chains too, and the other way round.
- **Price and change.** The price is the newest trade, with its time. The change is from `adjusted_previous_close`, as the tool's `guide` says. `close` isn't used: it is the last completed session's, which in the evening is today's.
- **Left to the next source:** a symbol in `not_found`, one with no price, one that never traded or whose `state` isn't `active`, and the tickers the app takes for a coin. `state` is the listing's, so a trading halt may not show there: **unconfirmed**. If the tool turns a whole call down, the halves are asked apart until the symbol at fault is found; three such calls in a row hold it like any other failure. The schema doesn't say whether the tool ever does this.
- **Real-time or delayed** is **unconfirmed** (#135), so no label says either. Check says so, in the words of `QUOTE_FRESHNESS` in `quotes.js`: change that one line once it is known.

## The Plugin's Price Bars (#128)

`priceBars.js`, with the first Admin's sign-in and at the quotes' pace, the two taking turns. It calls `get_equity_historicals` only when the core asks for bars, always with `adjustment_type: "split"`, as the other sources' bars are.

| Bar Interval | Made from | Why |
|---|---|---|
| 5m | `5minute` | |
| 1h | `30minute` | `hour` bars start on the clock hour, so the first would mix 09:00 with 09:30 ET. The other sources' hours count from the open. |
| 1d | `day`, `regular` only | They start at 00:00Z of their trading day, as the core's do. |

The core makes 15m, weekly and monthly bars from these, and asks for no other interval.

- **Sessions.** It declares `all`, asked for as `24_5`. The bars from 20:00 to 21:00 ET are passed on; what is shown of them is #118's question. `session` isn't read.
- **The bar still forming** is made from `15second` bars for 5m and `minute` bars for 1h. A refresh asks for only those, in one call. If they can't be had, the request fails. Today's daily bar is made from today's `minute` bars while `core` is open. From the close to 00:00Z it is left out, so that the core gets it from another source, with the closing auction.
- **Limits.** Calls cover at most 21 days of `5minute`, 140 of `30minute` and 18 years of `day`, which stay under 5,000 bars in `24_5`. A range that can't be had whole within 4 seconds fails, and the next source is asked.
- **Full daily history** (the first 5Y or MAX chart of a symbol) goes to the next source, since Robinhood's real bars for SPY start only in September 1999.
- **Left to the next source** for a minute: a symbol in `not_found`, or one the tool turned down.
- **Unconfirmed** (#135): that `15second`, `minute` and `30minute` bars cover the same hours in `24_5` as the `5minute` ones the spike asked for, that short bars add up to the long ones, volume included, and how far a `day` bar's close is from the official one, which its schema says it isn't.

## The Plugin's option chains (#129, #191)

`optionChains.js`, with the first Admin's sign-in and at the same pace, after the quotes and Price Bars: while those wait, one call in four is for a chain. An expiration is read with `get_option_chains`, then `get_option_instruments` by `chain_id` and expiration, then `get_option_quotes`. The stock's own price comes from the Plugin's quotes (`get_equity_quotes`). No other tool is used.

- **Delayed.** `get_option_quotes` calls its quotes real-time, but that is **unconfirmed** (#135), as for the stock quotes, so every chain says it is delayed (`delayed: true`, #191). Once a live check in regular hours shows the quotes are real-time, drop it together with `QUOTE_FRESHNESS`.
- **Open interest and volume** are passed on as Robinhood gives them, 0 included. The schema requires both in a quote; a contract Robinhood has no quote for has neither, nor any price or greek.
- **How long a chain takes.** One of up to 100 contracts needs three calls and can come in time the first time. One of 450 needs about eleven, some 15 seconds, and the core waits 5. So the first request for it fails, the next source answers, the reading goes on, and the widget's next poll, 20 seconds later, gets it. That first failure counts in the provider health stats.
- **Never in part.** An answer has every contract. Expirations and contracts are kept for the ET day and read again each hour behind the answers. A request reads the quotes afresh, nearest the money first; what isn't read in time is read just after, and is up to 2 minutes old in the answer. If any is older, the request fails. A chain nobody has asked for in a minute is no longer read.
- **`get_option_quotes`** is asked for 100 contracts at a time. Its real limit is **unconfirmed**: contracts of a call it turns down, or that it leaves out, are asked for again 20 at a time.
- **Greeks.** `delta`, `gamma`, `theta`, `vega` and `implied_volatility` are passed on in Robinhood's units, which are the contract's. `rho` has no place there. **No live call has shown a greek with a value** (#135): the mapping follows the schema. Each null one is passed on as missing, never estimated by the Plugin; the core then works out a missing delta itself, as for the built-in sources.
- **Bid and ask.** The `guide` says to drop a zero. A zero bid with an ask is kept, since nobody bidding is a fact; with no ask either, the book is closed and both are missing.
- **No last price.** Robinhood gives a mark between bid and ask, not a last trade, so the Last column is empty, as with tastytrade's chains. The core prices option Positions by the last trade, so one whose chain Robinhood serves has no live price there; a Linked Portfolio's then shows its Broker's mark.
- **Expirations.** One that is over is left out, today's as soon as its options stop trading.
- **Left to the next source:** a stock with no options; an adjusted chain (a `trade_value_multiplier` other than 100, a `cash_component`, more than one underlying stock, or a symbol other than the stock's, such as `XYZ1`); an index's chains, since the shape of `get_index_quotes`, which has the index's value, wasn't recorded, and SPX and SPXW can share an expiration; a chain in which no contract has a bid or an ask; and a chain whose stock has no price, since the core would show every contract as out of the money.
- **Unconfirmed** (#135): how Robinhood writes a class share's chain (`BRK.B` or `BRKB`; both are taken), and that an adjusted chain's symbol differs from the stock's.

## Findings

From the runs of 2026-12-18, 20:43–23:28 ET (#122), with the market closed. Server `robinhood-trading` 1.23.2. Two things are still open: whether quotes are real-time, and whether greeks arrive with values. Both need a run in regular hours.

### Tools

There are 88 tools. [`robinhood-mcp-tools.json`](robinhood-mcp-tools.json) holds each one's name, description, annotations and input schema, plus the output schema of the ones this epic uses. Read-only tools carry `readOnlyHint: true`; the others, `review_*_order` included, carry no annotations at all. Robinhood publishes output schemas, so a shape not seen here (a held position, an order with fills) can be taken from that file.

Every answer is `{"data": ..., "guide": "..."}`. `guide` is prose for a chat agent, not data. Prices and quantities are decimal strings.

### Signing in

- The authorize page is `https://robinhood.com/oauth`, the token endpoint `https://api.robinhood.com/oauth2/token/`. Public client, PKCE S256, scope `internal`.
- **Registration accepts every redirect URI tried:** `localhost`, `127.0.0.1`, a `.local` name, a LAN IP and a Tailscale name, all over plain HTTP. It answers each with the same shared client id.
- **The authorize page** is known to take `http://localhost:<port>/callback`: that sign-in completed. The other addresses haven't been confirmed there, and a public HTTPS address is untested. Until they are, an install on another machine signs in on localhost through an SSH tunnel.
- The stored refresh token worked on a later run, without signing in again.

### Rate limits

None seen: no 429 and no rate-limit headers in 34 tool calls at about one a second. The real limit is unknown.

### Quotes

`get_equity_quotes` takes a list of symbols and describes itself as real-time. At 23:27 ET on a Friday, the newest bid and ask were from 19:59:56 ET, the end of the post-market session, so this run **can't tell real-time from delayed**.

`last_trade_price` is the last regular-session trade; `last_non_reg_trade_price` is the last one outside it. Use whichever has the newer timestamp.

### Price Bars

`get_equity_historicals` needs a `start_time` and returns at most 5,000 bars for an explicit interval. Only completed bars come back, so today's daily bar is missing until it closes.

| Intervals | Result for SPY |
|---|---|
| `15second`, `30second`, `minute`, `5minute`, `10minute`, `15minute`, `30minute`, `hour`, `4hour` | Bars |
| `day`, `week`, `month` | Bars |
| `3month`, `6month`, `year`, `5year`, `10year`, `20year`, `50year` | Listed, but answered with an empty list and no error |

| `bounds` | Hours covered, ET, from 5-minute bars |
|---|---|
| `regular` (default) | 09:30–16:00 |
| `trading` | 09:00–18:00 |
| `hyper_trading` | 07:00–20:00 |
| `extended` | 04:00–20:00 |
| `24_5` | All day from Sunday 20:00 to Friday 20:00 |
| `24_7` | All day, every day, mostly filled with `interpolated` bars at weekends |

- Drop bars marked `interpolated: true`: they carry no trades. SPY's monthly bars before September 1999 are all of this kind.
- Each bar has a `session`: `reg`, `pre`, `post` or `overnight`. `24_7` never says `overnight`, so use `24_5` for overnight bars.
- `24_5` has overnight bars from 20:00 to 21:00 ET, which El Dorado's market calendar counts as closed. It's the same gap as tastytrade's in #118.

### Options

- Option chains exist: `get_option_chains` gives expirations, `get_option_instruments` the contracts of an expiration with bid, ask and mark, 100 to a page and in no strike order.
- `get_option_quotes` has `implied_volatility`, `delta`, `gamma`, `theta`, `vega` and `rho`, plus open interest and volume. They were all null for the one contract asked about, a deep in-the-money SPY call with no open interest. The script now asks about the contract nearest the money.
- **Multi-leg orders exist:** `place_option_order` takes 2 to 4 legs. Opening more than one leg needs option level 3 and a margin or limited margin account.

### Accounts

- `get_accounts` lists the user's other accounts beside the MCP account. Exactly one has `agentic_allowed: true`, and that is the MCP account, the only one that can trade.
- The Account Type is in `brokerage_account_type` (`individual` here); `type` is the trading type (`margin` and `limited_margin` here). `nickname` is there only when set. The balances come from `get_portfolio`, not from here.
- `get_portfolio` and `get_equity_positions` answered for both accounts, the one that can't trade included. Neither held shares, so the position shape comes from the output schema.

### Orders

Read from the schemas; no order tool was called. What the Broker makes of them is under "The Plugin's orders".

- **Equity types:** `market`, `limit`, `stop_market`, `stop_limit`. **Time-in-force:** `gfd`, `gtc`. **`market_hours`:** `regular_hours`, `extended_hours`, `all_day_hours`; the last two take limit orders only.
- `review_equity_order` and `review_option_order` simulate an order, for the Order Preview. They answer with `order_checks` and `customer_approval_required`.
- **An order may wait for the user's approval.** If approvals are on for the account, `place_*_order` creates an approval that the user accepts or declines in the Robinhood app, and it can expire. Only the user can change that setting. `get_trade_approval_setting` and `get_trade_approvals` read it.
- `ref_id` makes a retry safe: send the same one again after a transport failure.
- Fills are the `executions` in `get_equity_orders`, `get_option_orders` and the stock orders inside `get_advanced_orders`.

### Response shapes

The `data` of each answer, redacted to types.

`get_equity_quotes`:

```json
{
 "results": [
  {
   "symbol": "string",
   "quote": {
    "symbol": "string",
    "last_trade_price": "string (decimal)",
    "venue_last_trade_time": "string (date-time)",
    "last_non_reg_trade_price": "string (decimal)",
    "venue_last_non_reg_trade_time": "string (date-time)",
    "adjusted_previous_close": "string (decimal)",
    "previous_close": "string (decimal)",
    "previous_close_date": "string (date)",
    "bid_price": "string (decimal)",
    "venue_bid_time": "string (date-time)",
    "ask_price": "string (decimal)",
    "venue_ask_time": "string (date-time)",
    "has_traded": "boolean",
    "state": "string"
   },
   "close": {
    "symbol": "string",
    "date": "string (date)",
    "price": "string (decimal)",
    "interpolated": "boolean",
    "source": "string"
   }
  }
 ]
}
```

`get_equity_historicals`:

```json
{
 "results": [
  {
   "symbol": "string",
   "interval": "string",
   "bounds": "string",
   "bars": [
    {
     "begins_at": "string (date-time)",
     "open_price": "string (decimal)",
     "close_price": "string (decimal)",
     "high_price": "string (decimal)",
     "low_price": "string (decimal)",
     "volume": "number",
     "session": "string"
    }
   ]
  }
 ]
}
```

`get_option_chains`:

```json
{
 "chains": [
  {
   "id": "string (uuid)",
   "symbol": "string",
   "can_open_position": "boolean",
   "cash_component": null,
   "expiration_dates": [
    "string (date)"
   ],
   "trade_value_multiplier": "string (decimal)",
   "underlying_instruments": [
    {
     "instrument": "string",
     "symbol": "string"
    }
   ],
   "min_ticks": {
    "above_tick": "string (decimal)",
    "below_tick": "string (decimal)",
    "cutoff_price": "string (decimal)"
   },
   "late_close_state": "string",
   "extended_hours_state": "string",
   "settle_on_open": "boolean",
   "sellout_time_to_expiration": "number"
  }
 ]
}
```

`get_option_instruments`:

```json
{
 "instruments": [
  {
   "id": "string (uuid)",
   "chain_id": "string (uuid)",
   "chain_symbol": "string",
   "underlying_type": "string",
   "expiration_date": "string (date)",
   "sellout_datetime": "string (date-time)",
   "strike_price": "string (decimal)",
   "type": "string",
   "state": "string",
   "tradability": "string",
   "trade_value_multiplier": "string (decimal)",
   "min_ticks": {
    "above_tick": "string (decimal)",
    "below_tick": "string (decimal)",
    "cutoff_price": "string (decimal)"
   },
   "quote": {
    "mark_price": "string (decimal)",
    "adjusted_mark_price": "string (decimal)",
    "bid_price": "string (decimal)",
    "ask_price": "string (decimal)",
    "updated_at": "string (date-time)"
   }
  }
 ],
 "next": "string"
}
```

`get_option_quotes`:

```json
{
 "results": [
  {
   "quote": {
    "instrument_id": "string (uuid)",
    "ask_price": "string (decimal)",
    "ask_size": "number",
    "bid_price": "string (decimal)",
    "bid_size": "number",
    "break_even_price": "string (decimal)",
    "adjusted_mark_price": "string (decimal)",
    "mark_price": "string (decimal)",
    "high_fill_rate_buy_price": "string (decimal)",
    "low_fill_rate_buy_price": "string (decimal)",
    "high_fill_rate_sell_price": "string (decimal)",
    "low_fill_rate_sell_price": "string (decimal)",
    "previous_close_price": "string (decimal)",
    "previous_close_date": "string (date)",
    "implied_volatility": null,
    "delta": null,
    "gamma": null,
    "rho": null,
    "theta": null,
    "vega": null,
    "open_interest": "number",
    "volume": "number",
    "chance_of_profit_long": null,
    "chance_of_profit_short": null,
    "updated_at": "string (date-time)"
   },
   "close": {
    "instrument_id": "string (uuid)",
    "symbol": "string",
    "date": "string (date)",
    "price": "string (decimal)",
    "interpolated": "boolean",
    "source": "string"
   }
  }
 ]
}
```

`get_accounts`:

```json
{
 "accounts": [
  {
   "account_number": "string (decimal)",
   "rhs_account_number": "string (decimal)",
   "type": "string",
   "unsettled_funds": "string (decimal)",
   "brokerage_account_type": "string",
   "is_default": "boolean",
   "agentic_allowed": "boolean",
   "option_level": "string",
   "management_type": "string",
   "affiliate": "string",
   "state": "string",
   "deactivated": "boolean",
   "permanently_deactivated": "boolean"
  }
 ]
}
```

`get_portfolio`:

```json
{
 "total_value": "string (decimal)",
 "equity_value": "string (decimal)",
 "options_value": "string (decimal)",
 "futures_value": "string (decimal)",
 "event_contracts_value": "string (decimal)",
 "crypto_value": "string (decimal)",
 "cash": "string (decimal)",
 "pending_deposits": "string (decimal)",
 "mutual_funds_value": "string (decimal)",
 "fixed_income_value": "string (decimal)",
 "currency": "string",
 "buying_power": {
  "buying_power": "string (decimal)",
  "unleveraged_buying_power": "string (decimal)",
  "display_currency": "string"
 },
 "crypto_buying_power": {
  "buying_power": "string (decimal)"
 }
}
```

`get_equity_positions`:

```json
{
 "positions": []
}
```
