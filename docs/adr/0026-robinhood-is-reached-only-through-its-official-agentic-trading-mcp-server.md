---
status: accepted
---

# Robinhood is reached only through its official Agentic Trading MCP server

Users want Robinhood as a Broker and a Market Data Source, beside tastytrade (#120). There are two ways in: the private `api.robinhood.com` endpoints, with the user's username and password, and the **Agentic Trading MCP server** Robinhood opened to outside AI agents, at `https://agent.robinhood.com/mcp/trading`. A read-only spike (#122) signed in to the MCP server with a real account and recorded what it offers. Its findings are in [`docs/research/robinhood-mcp.md`](../research/robinhood-mcp.md), the evidence for this ADR. When this was decided `plugins/robinhood` held only the read-only check script. The Plugin has since been built as decided here (#124 to #131), and ships switched off in the batteries-included image (#132). It hasn't been checked against live Robinhood beyond the spike (#135).

## Decision

**The Robinhood Plugin is an MCP client of Robinhood's official server, and never calls the private endpoints.** It is first-party and MIT, in `plugins/robinhood`. The server has tools for everything the Plugin needs: accounts, balances, positions, orders with their fills, quotes, Price Bars and option chains. Whether its quotes are real-time, and whether greeks arrive with values, is still open (#135). The one thing on `api.robinhood.com` it calls is the OAuth token endpoint that Robinhood's sign-in itself names.

The private endpoints are ruled out because they are undocumented, can change without notice, and need the user's Robinhood password, which El Dorado should never hold. Password sign-in through them has also been broken since late 2025 (#120). And we read them as breaching the Customer Agreement: no consent of Robinhood's covers them, while the MCP server is the route it publishes for outside software. Its §4.7 says: "You agree not to allow any person access to your Account, your Account username or password, or permit any other person to give orders or instructions on your Account to Robinhood, without the prior consent of Robinhood."

**El Dorado is not a Licensee Product, so we seek no written consent from Robinhood.** This is our reading of Robinhood's published terms. Robinhood hasn't confirmed it, and it isn't legal advice. Both sources were read on 2026-12-18.

§29.1 of the [Robinhood Customer Agreement](https://cdn.robinhood.com/assets/robinhood/legal/Robinhood-Customer-Agreement.pdf) ("Revised December 18, 2026"):

> Robinhood may, in Robinhood’s sole discretion, provide third parties with an application programming interface (“API”) and other materials, including through a Model Context Protocol (“MCP”) server hosted by Robinhood or one of its affiliates, and other materials in accordance with any accompanying documentation (collectively, the “API Package”) (such third parties, “API Licensees”), to make available certain features and functionality of Robinhood’s mobile applications, websites, or technology platform via the API Licensees’ products (such products, the “Licensee Products”). The API Package and the Licensee Products are collectively referred to as the “API Products”. You may not use the API Package or develop Licensee Products without Robinhood’s express written consent (and Robinhood may decline any such request for use or development in its sole discretion).

Robinhood's support page, [Connect your AI agent](https://robinhood.com/us/en/support/articles/agentic-trading-overview/#ConnectyourAIagent), after naming platforms such as Claude Code and ChatGPT:

> In addition to the platforms above, Robinhood also supports connecting from Perplexity, OpenClaw, Replit, AWS Quick, Poke, and any localhost platform. Just use the Robinhood Trading MCP link: https://agent.robinhood.com/mcp/trading and follow the authentication steps. If you’d like to connect from another platform, please contact support.

- **We are not an API Licensee.** We hold no relationship with Robinhood, it provides us nothing, and we don't operate El Dorado for anyone. El Dorado is MIT software that each user runs and connects with their own MCP account, under their own Customer Agreement. No credentials, orders or data pass through a server of ours.
- **The user's own use is the one Robinhood invites.** §29.1 also forbids using the API Package without written consent. We take the support page, which supports "any localhost platform" with no request to make, as that consent for a copy a user runs themselves. We count El Dorado as such a platform: it is self-hosted software with an AI assistant, and its sign-in comes back to localhost, also when an SSH tunnel carries it to the user's own remote machine. The page says no more about what a localhost platform is, so this is the weakest step in the reasoning.
- **The reasoning ends where those facts do.** If we hosted El Dorado for others, or a Robinhood sign-in passed through our servers, we would need Robinhood's consent first. If either text changes, decide this again. It also doesn't cover a User who signs in to Robinhood on a server someone else runs: their refresh token is then kept on that person's server, which is between the two of them and Robinhood (§4.7, §29.1).

**The Broker lists every account, and only the MCP account can trade.** The **MCP account** is the dedicated one a user opens while signing in (§29.8 of the Customer Agreement, on AI agents, calls it an "Agentic Account"). `get_accounts` returns the user's other accounts beside it, and marks it alone `agentic_allowed: true`. The Broker lists them all, so any can be a Linked Portfolio, and refuses an order to any other in its Order Preview, with a plain message that only the MCP account can trade. The core sends no order without an Order Preview (ADR-0011), so this needs no Plugin API change. There is no Robinhood sandbox among the server's tools, so every account it lists is in the `production` Order Environment, and the Broker must say so: the contract takes an account that names none as `sandbox`.

**Market data comes from the first Admin's sign-in, server-wide**, as tastytrade's does (ADR-0021). Each User's Broker uses only their own sign-in.

**The Plugin owns its OAuth redirect flow**, through its own routes, with Setup steps that explain it: dynamic client registration, a public client, PKCE S256 and a refresh token kept per User. The core gets no OAuth facility until a second Plugin needs one; with one caller we would be guessing its shape. Building it (#124) took three small additions to the Plugin API (2.8.0) that know nothing of OAuth: `setSetting` for a Setting the Plugin saves itself, a button on a setup step, and the web app's `/callback`, which hands the request to the Plugin its `state` names. That last one exists because `/callback` is the only path confirmed below, and a Plugin's routes are all under `/api/plugins/<id>`.

**It signs in on `http://localhost:<port>/callback` only.** Robinhood's registration accepted every plain-HTTP address tried (`localhost`, `127.0.0.1`, a `.local` name, a LAN IP and a Tailscale name), but only the localhost one is confirmed at the authorize page, where a sign-in completed. For an install on another machine, the Setup steps explain how to reach it on localhost through an SSH tunnel. Other addresses are offered only once a live check (#135) confirms them.

## Considered options

- **The private endpoints, through an unofficial client.** They would allow trading in any account. Rejected for the reasons above.
- **Asking Robinhood for written consent as an API Licensee first.** Rejected: it fits a company offering a product to Robinhood's customers, not software people run for themselves, and would hold the Plugin up with no date.
- **Listing only the MCP account.** Rejected: Robinhood lets the sign-in read the others, and seeing them as Linked Portfolios is half of what users want.
- **A "can't trade" flag on accounts in the Plugin API.** The order ticket could then refuse sooner. Rejected for now: one Broker needs it, and its Order Preview already refuses.

## Consequences

- **Robinhood can end this at any time.** §29.7(c) lets it revoke an API Product's authorization "at any time, for any reason, with or without cause and without prior notice to you", and §29.7(g) lets it disable MCP connectivity for reasons including "excessive market data usage". No rate limit is published and the spike saw none, so the Plugin paces its requests. If Robinhood's terms change, re-read the two texts quoted here first, and §29.8, which covers orders placed by AI agents.
- **Server-wide market data sits uneasily with §29.7(d)** on a server with several Users: "You agree that access and use of the API Products is solely for your own personal use and not for any other purposes." An install with one User doesn't raise it. An Admin who shares a server takes that on under their own agreement.
- **An order may wait for the user's approval.** If approvals are on for the account, Robinhood holds an order until the user accepts it in the Robinhood app, and the approval can expire. Only the user can change that setting. El Dorado must show such an order as waiting for approval, never as placed. The Broker contract couldn't say that, so #130 added it (Plugin API 2.11.0, ADR-0011).
- **Users bear the risk of the orders El Dorado sends.** The Setup steps and the README say so, and that they connect under their own Customer Agreement, can only trade from the MCP account, and may be asked by Robinhood to approve an order in its app (#132).
- Signing in to a remote install takes an SSH tunnel for now, a worse experience than tastytrade's pasted token.
- Robinhood can change its tools without notice. The spike's recording, [`robinhood-mcp-tools.json`](../research/robinhood-mcp-tools.json), is what to compare against.
