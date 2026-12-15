---
status: accepted
---

# The web app has one Owner Account, signed in with a passkey or a password

> **Partly superseded by [ADR-0021](0021-el-dorado-has-users-and-admins-and-each-users-data-is-their-own.md).** El Dorado now has more than one account: Users, some of them Admins. Everything here about passwords, passkeys, Web Sessions, the gate, the sign-in limit and recovery applies to each User. The ⏻ button is now **Sign out** in the TopBar's user menu (ADR-0018).

Until now the network was El Dorado's only boundary. The web app's `/api` proxy adds the API key to every request, so the key never reaches the browser, but the web app had no access check of its own. Anyone who could open the web port could read the Portfolio, the Audit Log and the Memory Entries, change Settings, and act through Pending Actions and trading. ADR-0010 said as much ("whoever can open the web UI is treated as its owner") and leaned on binding to `127.0.0.1` and on `API_KEY` and `WEB_ORIGIN`. That stops being enough once the app is reached over Tailscale, a LAN or a reverse proxy, which is how a home server is usually run, and now that a Broker can place real orders (ADR-0011).

## Decision

**El Dorado gets a sign-in for its one user, the Owner Account.** There is exactly one account and never a second: El Dorado is a single-owner app, and every piece of data in it belongs to that owner. There are no users, roles or invitations.

- **A passkey is the default way to sign in, and a username and password is the fallback.** A passkey alone is enough; it is not a second factor on top of the password, and the password is not a second factor on top of the passkey. Passkeys come in #18; #17 builds the username and password and the gate. Managing the sign-in from Settings (changing the password, listing, renaming and removing passkeys, signing out other sessions) is #19.
- **The network is no longer the only boundary.** Binding to localhost, `API_KEY` and `WEB_ORIGIN` all stay. The sign-in is one more boundary in front of them, not a replacement.

### The gate

Every page and every `/api` request through the web app needs a signed-in **Web Session**.

- Without one, a page redirects to `/sign-in` (keeping where it was going in `?next=`, which only ever points back into the app). The proxy answers an `/api` call with 401 and never forwards it with the API key. Before the Owner Account exists every page redirects to `/setup`, and `/sign-in` does too.
- The only exceptions are the sign-in and setup pages, the web app's own `/auth/*` routes (sign in, create the account, sign out, check the session), and Next's static assets under `/_next`.
- Pages are gated by Next middleware (`web/middleware.ts`, on the Node.js runtime so it can read the API key file), and `/api` calls by the proxy itself (`web/app/api/[...path]/route.ts`), so neither depends on the other. Both fail closed: when the API server can't answer whether a session is live, the page is a 503 and the call is not forwarded.
- The proxy refuses to forward to the Owner Account API (`/api/owner-account`, in any letter case or encoding) at all, signed in or not. Only the web app's server side calls it.
- The `/auth/*` POST routes refuse a request a browser marks as coming from another site (`Sec-Fetch-Site`), and sign-in and account creation take only a JSON body. SameSite=Lax already keeps the cookie off such a request, but without this another site could still sign the owner out, create the Owner Account on a fresh install, or sign the browser in to an account of its choosing.
- **Calling the API directly with `API_KEY` is unchanged.** The API does not ask for a Web Session; holding the API key already means holding the server's own secret. The web app is the API key's only browser-facing holder, and it now asks for a session before using it.

### Where the account and sessions live

In the API server, in `terminal.db` (`server/src/ownerAccount.ts`): an `owner_account` table that holds one row at most (its key is fixed at 1), and a `web_sessions` table. The web app has no database of its own and reaches the account through the Owner Account API (`server/src/routes/ownerAccount.ts`), behind the API key like every other non-public route.

- **The password is stored only as a salted scrypt hash** (N=2^15, r=8, p=1, a 16-byte random salt, a 64-byte key), with its parameters in the stored string (`scrypt$N$r$p$salt$hash`) so the cost can be raised later. It is not a Setting: no env var sets it, the Settings API never lists it, and no API returns it or its hash. scrypt is in Node's standard library, so this adds no dependency; argon2 would have needed a native module in both Docker images.
- A wrong username takes as long to refuse as a wrong password, and both get the same message ("Wrong username or password."), so neither is confirmed.
- Usernames are trimmed and compared exactly. Passwords need at least 8 characters.

### Sessions

- The session cookie, `eldorado_session`, is HttpOnly and SameSite=Lax, Secure when the request came over HTTPS (directly, or with `X-Forwarded-Proto: https` from a reverse proxy), and holds an opaque random id (32 random bytes). The browser's scripts never see it.
- Sessions are stored server-side, as a SHA-256 of the id, so a copy of `terminal.db` can't be used to sign in. They expire 30 days after sign-in. There is no sliding renewal; the owner signs in again once a month per browser.
- Signing out (the ⏻ button in the TopBar, a form POST to `/auth/sign-out`) deletes the session on the server, so the cookie stops working everywhere, and clears it. An open page checks its session every minute and when it becomes visible, and goes to the sign-in page once it has ended.
- A session is opened by the same `createSession()` whichever way the owner proved who they are, so a passkey (#18) plugs in beside the password without changing sessions or the gate.

### Abuse limits

**Failed password sign-ins are limited per account, not per caller**: after 5 failures within 15 minutes, every password sign-in is refused with 429 and `Retry-After` until those 15 minutes are up, even with the right password, which is never even checked while limited. Each attempt counts as a failure before its password is checked, so guesses sent at the same time can't all slip under the limit; a success clears the count.

There is one account, and the API's only browser-facing caller is the web proxy, whose client address it can only trust under `TRUST_PROXY`. A per-IP limit would be either shared by everyone (the proxy's address) or forgeable. The cost of the per-account limit is that someone who can reach the sign-in page can keep the owner's *password* sign-in waiting, 15 minutes at a time. They can never lock it longer than that, a passkey sign-in (#18) won't be subject to this limit, and the count is kept in memory, so restarting the api clears it. The Owner Account API is mounted ahead of the API's per-IP `/api` limit (240 a minute), because every page and proxied call now checks a session from the web app's one address; counting those checks there would halve the owner's budget and let a guesser drain it.

### Creating the account: the Setup Wizard's first step

The Setup Wizard (ADR-0010) creates the account. Its first step, the account, is a page of its own at `/setup`, served before anything else exists, because the workspace the rest of the wizard overlays sits behind the gate and can't load until someone can sign in. Creating the account signs in straight away and opens the workspace, where the rest of the wizard shows as before when `setup.completedAt` is absent. That step can't be skipped.

- Before the account exists, whoever reaches `/setup` first creates it. The README says to create it before exposing the port.
- **An existing install that upgrades** has data and no account. Every page goes to `/setup`; creating the account touches nothing else, so all its data is kept. Its `setup.completedAt` Marker is already set, so the rest of the wizard doesn't show again.

### Passkeys (#18)

A passkey is the default way in. Verification is a maintained library's, `@simplewebauthn/server` in the API and `@simplewebauthn/browser` in the web app, not our own; `server/src/passkeys.ts` decides the relying party, stores the credentials and keeps the challenges.

- **The relying party comes from `WEB_ORIGIN`.** Its host name is the RP ID and its origin the only expected origin, on registration and sign-in alike. Browsers allow passkeys only in a secure context and never for an IP address, so when `WEB_ORIGIN` is an IP address, or plain HTTP to anything but `localhost`, the API offers no passkey and says why. The page adds its own checks before it shows a passkey button: it must be a secure context, at exactly that origin, in a browser with WebAuthn, and (to sign in) a passkey must be registered. Otherwise the sign-in page shows the password form with a one-line reason, and never a button that can't work.
- **Only public-key credentials are stored**, in `owner_passkeys` in `terminal.db`: the credential id, public key, signature counter, transports and when it was added and last used. One random WebAuthn user handle (`owner_passkey_user`) is shared by every passkey, and each registration lists the passkeys already registered (`excludeCredentials`), so a device that already has one refuses a second and the page says so. More than one passkey is allowed, one per device.
- **Discoverable and user-verified.** A passkey alone signs in, so registration requires a discoverable credential (`residentKey: required`) and both ceremonies require user verification (a PIN, fingerprint or face), not just a touch. Sign-in options list no credential ids, so the signed-out page reveals nothing about the passkeys except whether one exists, which it needs to choose what to show.
- **Every answer is checked** for its challenge, origin, RP ID, user verification, signature and signature counter (which must go up when the authenticator keeps one; synced passkeys report 0 and the check is then a no-op, as the spec allows). Challenges live in the API's memory, each for one kind of ceremony, usable once, for 5 minutes; at most 200 are pending and the oldest is dropped first, since asking for a sign-in challenge needs no Web Session. Someone who can reach the sign-in page could push the owner's challenge out by asking for 200 more; that delays a passkey sign-in (the owner asks again, or uses the password) but never lets anyone in. A restart forgets them, which only means asking again. A replayed or tampered answer, or one made for another origin or RP ID, is refused.
- **Signing in with a passkey opens the same Web Session** with the same `createSession()`, so the gate and the cookie don't change. It is not counted by the password limit: an answer can't be guessed, so there is nothing to throttle, and a password guesser can't hold up a passkey sign-in.
- **Registering needs a live Web Session.** The Setup Wizard offers it right after creating the account (skippable; where passkeys can't work it says why and goes on), and Settings › Passkeys adds one later. Listing, renaming and removing passkeys and changing the password came with #19 (below).
- **Recovery is unchanged.** `reset-password` resets only the password and leaves the passkeys. Changing `WEB_ORIGIN` to another host name leaves the stored passkeys unusable (they belong to the old RP ID); the password still works and new passkeys can be registered.
- **HTTPS is the owner's to provide**, as before. The README documents `tailscale serve`, which gives a tailnet machine an `https://<machine>.<tailnet>.ts.net` origin with a real certificate, and setting `WEB_ORIGIN` to it.

### Managing the sign-in from Settings (#19)

Settings has three sections for it, each acting straight away rather than through the Settings draft: **Passkeys**, **Password** and **Sessions**. Every call they make needs a live Web Session (the API checks `X-Session-Id`, which the web app's `/auth` routes fill from the cookie), and every `/auth` route that changes something refuses a cross-site request and, when it carries a body, anything but JSON, like the sign-in routes.

- **Passkeys are listed with a name, when each was added and when it was last used**, never their public key or counter. A new passkey is called "Passkey N" (the first N past the number registered that no passkey already has); passkeys registered before #19 are named the same way, in the order they were added, when the API starts. Names are trimmed, at most 64 characters, without control characters. The list's id is the credential id, which the owner's devices already hold; it is escaped into the API path.
- **Renaming and removing need only the session.** Removing asks for confirmation in the page. A removed passkey's row is deleted, so its next answer is refused like any unknown credential. Sessions it opened are not ended: they are the same as any other session, and **Sign out other sessions** ends them.
- **Never locked out: the password can be changed but never cleared**, so even the last passkey can be removed. There is no route that clears the password, and a new one has to pass the same rules as at creation (8 to 1024 characters).
- **Changing the password needs proof in the same request**, not only the session: the current password, or a passkey's answer to a fresh challenge. A stolen or forgotten-open session alone can't change it. We chose proof-in-the-request over a "recently signed in" window on the session: it needs no new session state, and "fresh" is then exactly the challenge's 5-minute, single-use life. The passkey challenge is of its own kind, **confirmation** (`POST /api/owner-account/password/options`), so its answer can't open a session, and a sign-in answer can't change the password. The current password is checked under the same per-account limit as a password sign-in (a guess counts before it is checked, a right one clears the count), so a session can't be used to guess the password around that limit.
- **A password change ends every other Web Session and keeps the current one.** A password is changed most often because it may be known to someone else, who may also have signed in with it; ending their sessions is the point. Ending the current one too would only make the owner sign in again with the password they just set. `reset-password` still ends every session, since whoever runs it isn't in a browser.
- **Sign out other sessions** (`DELETE /api/owner-account/sessions/others`) ends every Web Session except the one asking, and says how many it ended. The current browser keeps its cookie.

### Recovery

**A command run on the server resets the password**: `npm run reset-password` in the server workspace, or `docker compose exec api npm run reset-password` in Docker (`server/src/resetPasswordCommand.ts`). It asks for the new password twice without echoing it (or reads one line from a pipe), can change the username with `--username`, and ends every Web Session. Being able to run it already means having the server, which holds every byte of the data the sign-in protects, so it asks for nothing else. It doesn't clear the in-memory sign-in limit; restarting the api does.

## Considered options

- **Gate in the API, not the web app.** Rejected: direct API access with `API_KEY` must keep working as it is (scripts, other clients), and the browser never talks to the API itself.
- **Keep sessions in the web app's memory, or in a signed cookie with no server state.** Rejected: the web container mounts the data volume read-only and keeps no state, so in-memory sessions would end with every restart, and a self-contained signed cookie can't be ended by signing out or by a password reset.
- **More than one account, or accounts with roles.** Rejected: El Dorado has one owner, and every row in it is theirs. A second account would need ownership on every table for no one who has asked for it.
- **Make the account an env var (`ADMIN_PASSWORD`).** Rejected: it would sit in plain text in `.env` and the container environment, which is what the hash is meant to avoid, and env vars are how a user who isn't a developer gets stuck (ADR-0010).
- **Rate-limit per IP.** Rejected for the reasons under Abuse limits.

## Consequences

- ADR-0010's "Who can change Settings" no longer holds as written: whoever can open the web UI must now also sign in. Everything else there stands.
- New in the API: `server/src/ownerAccount.ts`, `server/src/signInThrottle.ts`, the Owner Account API at `/api/owner-account` and the `reset-password` script. New in the web app: `middleware.ts`, the `/sign-in` and `/setup` pages and the `/auth/*` routes, and the ⏻ sign-out button in the TopBar.
- The web app makes one more call to the API for each page and each proxied `/api` request, to check the session. Both run on the same host, and the check is one SQLite lookup.
- CONTEXT.md gains **Owner Account** and **Web Session**; the **Setup Wizard** entry gains its account step.
- #18 adds `server/src/passkeys.ts`, the passkey paths of the Owner Account API, the web app's `/auth/passkeys` and `/auth/passkey-sign-in` routes, the passkey-first sign-in page, the Setup Wizard's passkey offer and Settings › Passkeys, and two dependencies, `@simplewebauthn/server` and `@simplewebauthn/browser`.
- #19 adds a `name` column to `owner_passkeys`, `changePassword` and `endOtherSessions` to the Owner Account store, the Settings paths of the Owner Account API (listed in `server/src/routes/ownerAccount.ts`), the web app's `/auth/passkeys/registered`, `/auth/passkeys/[id]`, `/auth/password` (and its `options`) and `/auth/sign-out-others` routes, and Settings' Password and Sessions sections.
