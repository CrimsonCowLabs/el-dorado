---
status: accepted
---

# The OpenAI Codex LLM Provider signs in with a ChatGPT device code and calls the Codex backend

> **Renamed by [ADR-0015](0015-el-dorado-sells-one-time-plugin-licenses-through-a-self-run-rust-licensing-service.md).** This ADR predates the rebrand to El Dorado; its old product, env var, config, package and manifest names are kept as historical text. The Codex `originator` header is now `eldorado`, and the User-Agent starts `ElDorado`.

Users with a ChatGPT plan (Plus, Pro, Business) want the AI assistant to run on that plan's Codex allowance instead of a per-token API key. OpenTerminal often runs on a different machine from the browser, such as a server reached over Tailscale or a Docker host. So signing in can't depend on the browser reaching the server, or the server reaching the browser.

There are two ways for a third-party app to sign in:

- **Reuse the Codex CLI's public OAuth client** (`app_EMoamEEZ73f0CkXaXp7hrann`) and call `chatgpt.com/backend-api/codex/responses`. Nous Research's Hermes Agent, opencode and Cline all do this. Hermes logs in with a device code by default, which works from any machine.
- **OpenAI's official Sign in with ChatGPT (SIWC)** token sharing calls `api.openai.com/v1/responses`. It only offers a browser redirect to `127.0.0.1`. A remote install would have to ask the user to paste the dead callback address back into the app. Nothing in OpenAI's docs says that paste works. The program is also labelled preview.

We chose the Codex client with a device code, following Hermes Agent. The device code gives exactly the experience we want for a remote install: the user opens a link on their own computer, types a short code, and the server finishes by itself. Hermes already uses it with the maintainer's own account, so it is proven. We accept that the endpoint is unofficial. OpenAI's SIWC docs say not to call `backend-api`, and the endpoint can change without notice.

## Decision

**A new LLM Provider, `openai-codex`**, labelled "OpenAI Codex (sign in with ChatGPT)". It sits alongside `anthropic`, `ollama-cloud`, `ollama` and `groq`. It can be chosen in the Setup Wizard, in Settings and as the Fallback Provider.

**Its credentials are a Provider Sign-in, not a Setting.**
- The access token, the rotating refresh token, the ID token and the `chatgpt_account_id` are stored in the `settings` table in `terminal.db`, next to Markers and Trade Grants. They are OpenTerminal's own copy, separate from any Codex CLI login.
- No env var overrides them, because the tokens rotate and a fixed env value would go stale.
- Importing `~/.codex/auth.json`, or falling back to the Codex CLI's token, is out of scope. A Docker server can't see that file. Sharing one rotating refresh token between two apps makes each one invalidate the other's, which is why Hermes keeps its own store too.
- The tokens are write-only, like secrets (ADR-0010). Settings shows only "Signed in as `<email>` (`<plan>`)", "Expired: sign in again" or "Not signed in", taken from the ID token.
- There is one sign-in at a time, and signing in again replaces it.

**Signing in uses a device code only.** There is no browser loopback login and no `/auth/callback` page.
1. Clicking **Sign in** makes the server request a code (`POST auth.openai.com/api/accounts/deviceauth/usercode`).
2. Settings shows the code in large type, with a copy button, a link to `auth.openai.com/codex/device` and a 15-minute countdown.
3. The server polls `…/deviceauth/token`, where 403/404 means "still pending". It then exchanges the returned authorization code and PKCE verifier at `auth.openai.com/oauth/token`, with `redirect_uri=https://auth.openai.com/deviceauth/callback`.
4. The panel switches to "Signed in as …" by itself. Cancelling stops the polling.

If device-code login isn't enabled on the account, the user sees how to turn it on (ChatGPT security settings for a personal account, or workspace permissions set by an admin), with a link.

**Tokens.**
- The access token is refreshed shortly before its JWT `exp`.
- Refresh tokens rotate, so refreshes are serialized: one refresh at a time, re-reading the stored token first, so concurrent chat requests never spend the same refresh token twice.
- A refresh error that can't be retried marks the sign-in expired, not deleted. These are `refresh_token_expired`, `refresh_token_reused`, `refresh_token_invalidated` and `invalid_grant`. The chat then gets a 503 asking the user to sign in again. Expiry never switches to another LLM Provider.
- A network failure or a 5xx never touches the stored sign-in.
- Signing out deletes the sign-in locally. No revocation endpoint is known, so the UI says the session can also be ended from ChatGPT.

**Chat.**
- Endpoint: `POST chatgpt.com/backend-api/codex/responses` in the Responses API shape, with `stream: true` and `store: false`. The stream is consumed in full inside `chat()`, which keeps its non-streaming contract.
- Headers: `Authorization: Bearer`, `ChatGPT-Account-ID`, and `originator: openterminal` with its own User-Agent. Like Hermes, OpenTerminal names itself rather than posing as the Codex CLI.
- Tool Calls are function tools.
- Images go to the model natively, as under `anthropic`, so there is no Vision Model.
- Reasoning effort is fixed at `medium`, with no Setting for now.
- `LLM_MODEL` is free text. Its built-in default is one current model id, written into the code and checked against the live list when this is built.
- A 429 `usage_limit_reached` is a rate limit (`isRateLimitError`), so it hands the request to the Fallback Provider. The user sees "your ChatGPT plan's Codex limit was reached", with the reset time from `resets_at`.

**Test connection.** It lists the models available to the signed-in account. That checks the sign-in and that `LLM_MODEL` is on the list (`unknown-model` lists the models found). It adds one failure reason, `not-signed-in`. Like the others, it never saves anything.

This amends ADR-0010's Settings tiers. The Setup Wizard and Settings tier offers OpenAI Codex among the `LLM_PROVIDER` choices. For `openai-codex`, "that provider's key or base URL" is a **Sign in with ChatGPT** button that creates a Provider Sign-in, not a Setting.

## Considered options

- **OpenAI's official Sign in with ChatGPT, finishing remote installs by pasting the callback address.** We decided this first, then rejected it. The paste is unverified, the program is a preview, and pasting a dead page's address is a worse experience than typing a code. It stays the path to switch to if OpenAI closes the Codex endpoint to third-party clients. That switch would change the endpoint and the sign-in flow, but the Provider Sign-in concept would stay.
- **A browser loopback login on `localhost:1455`.** Hermes offers this as an opt-in. Rejected: it only works with the browser on the same machine, or through an SSH tunnel, and the device code covers every case.
- **Importing or sharing the Codex CLI's `~/.codex/auth.json`.** Rejected; see "Its credentials are a Provider Sign-in" above.
- **Several stored ChatGPT accounts, rotated on usage limits.** Rejected. One Active Provider holds one set of credentials, and the Fallback Provider already covers "a limit was hit, use something else".

## Consequences

- The endpoint, the client id and the device-code flow are all undocumented and may change. The picker's help text and the README say that the provider uses the ChatGPT plan's Codex allowance and relies on an unofficial OpenAI endpoint that may change.
- Each user has to enable device-code login on their ChatGPT account (or have their workspace admin allow it) before they can sign in.
- These must be checked with a real account before the rest is built: the models-list endpoint and its parameters, whether `instructions` is required, and the current default model.
- The sign-in tokens never appear in an Audit Log Entry, an API response or the browser.
