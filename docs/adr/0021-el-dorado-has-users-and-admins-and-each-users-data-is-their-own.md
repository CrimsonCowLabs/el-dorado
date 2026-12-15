---
status: accepted
---

# El Dorado has Users and Admins, and each User's data is their own

ADR-0016 gave the web app exactly one account, the Owner Account, "and never a second", and rejected more than one because "a second account would need ownership on every table for no one who has asked for it". Someone has now asked. El Dorado should be hostable for more than one person: a household on one home server, or a public host where people sign up. The owner who keeps their install behind Tailscale should see no difference except a Users list they never need.

## Decision

**El Dorado has Users, and some Users are Admins.** Every row of personal data belongs to exactly one User, and only that User can see or change it.

### Users and Admins

- **A User** signs in with a username and a password, and any number of passkeys, exactly as the Owner Account did (ADR-0016): the same hashing, sessions, passkey rules, per-account sign-in limit and Settings › Profile management. Usernames are unique, trimmed and compared case-insensitively. There is no email address and no self-service reset.
- **An Admin** is a User who can also change the server: server-wide Settings, Plugins and their server settings, the License Key, Sign-up mode, Shared AI and the Users list. **An Admin can't read another User's data**: admin powers are over the server, not over people's Portfolios.
- **The first User**, created at `/setup`, is an Admin. An Admin can make another User an Admin, and can step down, but **the last Admin can't be demoted, disabled or deleted**.
- **A forgotten password** is reset by an Admin from Settings › Users, which sets a temporary password the User must change at their next sign-in and ends their Web Sessions, or by `reset-password --username <name>` on the server. Passkeys are left alone, as before.

### Upgrading

The existing Owner Account becomes the first User and an Admin, with its username, password, passkeys and Web Sessions unchanged, and every existing row of personal data is assigned to it. Nothing about the owner's install changes until they add a User.

### What belongs to a User and what is shared

**Owned by a User**: Portfolios (and through them Transactions, Cash Balances, Daily Valuations, Broker links and Pending Orders), Pending Actions, Memory Entries, Audit Log Entries, Stored Images, chat history, the Workspace (one per User, ADR-0017's rules applied per User), Trade Grants, the Trading Switch, the onboarding Markers (each User gets their own Tour and the Setup Wizard's personal steps), their LLM Provider credentials and Provider Sign-in, their Broker credentials, and their API Tokens.

**Shared by the server**: market data and its caches, Price Bars, congress trades, installed Plugins and their server settings, the License Key, and the server's Settings (`WEB_ORIGIN`, market data keys and order, Sign-up mode and the rest).

Every owned table gets a `user_id`, and every query on one is scoped by it. A row of one User's is not found, rather than forbidden, for another.

### Settings: Personal and Server

The Settings page (ADR-0018) has two groups:

- **Personal**, for every User: **Profile** (username, passkeys, password, sessions, API Tokens), **AI** (their LLM Provider, or the server's when shared) and **Brokers** (their Broker credentials, linked accounts, Trade Grants and Trading Switch).
- **Server**, for Admins only and not shown to other Users: Market data sources and keys, Plugins, Users, Sign-up, Shared AI, Network (`WEB_ORIGIN` and the env-only tier, shown read-only) and License.

A Plugin's settings split the same way: a Plugin Setting is server-wide unless the Plugin declares it **per-user** (a minor Plugin API addition). A Broker's credentials are per-user; where the Broker's host is a server setting, that stays shared.

### AI and Brokers per User

- **Each User brings their own LLM Provider** (key, base URL, model, or ChatGPT sign-in). An Admin can turn on **Shared AI**, which lets Users without their own use the server's provider; it is off by default, so strangers who sign up can't spend the Admin's tokens. A User with neither sees the AI widget's "set up AI" message.
- **Broker credentials are always a User's own.** A Broker Plugin is installed and switched on by an Admin for the server; each User signs in to their own brokerage. (tastytrade's personal OAuth apps reach only their owner's account, ADR-0011, so each User registers their own; a hosted version offering one shared app would need tastytrade's third-party verification.)

### Getting an account: Sign-up mode

An Admin-only Setting, **Sign-up**, decides who can get an account:

- **Closed** (the default): only an Admin creates Users, from Settings › Users, giving each a temporary password to change at first sign-in.
- **Invite**: an Admin makes a single-use invite link, valid for 7 days, that lets one person choose their username and password.
- **Open**: anyone who reaches the sign-in page can create an account there. The Setting warns that every User shares the server's market-data quotas.

Limits that apply when Open: account creation is limited per client address (5 an hour; addresses are trusted only under `TRUST_PROXY`, otherwise one limit is shared by everyone), an Admin can set a **maximum number of Users**, and an Admin can **disable** a User (they can't sign in and their Web Sessions and API Tokens end) or **delete** one (with their data, after a confirmation that names it). There is no CAPTCHA.

### The API: API Tokens

The API has always been reached with `API_KEY`, which named no one. Now a call to an owned route must say whose data it is.

- **The web proxy** keeps sending `API_KEY` and adds the User of the Web Session. The browser still never sees either.
- **A User makes API Tokens** in Settings › Profile for their own scripts: each has a name, is shown once and stored only as a hash, is **read-only** or **full**, can expire (never, 30, 90 or 365 days), lists when it was last used and can be revoked. A full token can do what the User can in the web app except manage their own sign-in (password, passkeys, tokens). Disabling or deleting the User ends their tokens.
- **`API_KEY` alone, for one release, acts as the first Admin** (ended in #72) and logs a deprecation warning, so existing scripts keep working through the upgrade. In the release after, a call with `API_KEY` and no User is refused on owned routes and keeps working only on shared ones (market data, health).

## Considered options

- **Stay single-owner** (ADR-0016). Rejected: households and public hosts are now wanted.
- **Admins who can see every User's data.** Rejected: a public host's Admin is a stranger to its Users; server powers are enough to run it.
- **All Users equal.** Rejected: with open sign-up anyone could rewrite the server's keys.
- **One shared LLM Provider for everyone.** Rejected: open sign-up would spend the Admin's tokens without limit.
- **An `X-User-Id` header beside `API_KEY` for scripts.** Rejected in favour of API Tokens: a script holding `API_KEY` holds the whole server, and Users who aren't trusted with it still need API access to their own data.
- **Email addresses and reset emails.** Rejected: self-hosting is the main case and it would add mail configuration.

## Consequences

- ADR-0016's "exactly one account and never a second" no longer holds; everything else it says about passwords, passkeys, sessions and the gate now applies per User. ADR-0017's "one Workspace" is now one per User. ADR-0010's "whoever signs in can change Settings" now holds for Admins and for Personal settings only.
- A `users` table replaces `owner_account`, with roles and a disabled flag; passkeys and Web Sessions belong to a User; every owned table gains `user_id`; new tables for invites and API Tokens.
- The Plugin API gains per-user Plugin Settings.
- Building Settings › Users (#67) added two rules this ADR didn't spell out. The first Admin, like the last, can't be demoted, disabled or deleted, even while other Admins remain: `API_KEY` alone acted as them until #72, and the server's shared market data reads their per-user Broker credentials, so they must always exist and be an Admin (any other Admin can still step down). And deleting a User deletes their Audit Log Entries with the rest of their data: ADR-0002's append-only Audit Log has that one exception.
- Building the per-User LLM Provider (#69) named "the server's provider", which Shared AI lends: it is the first Admin's own, as the server's shared market data already reads their Broker credentials. So the LLM env vars (`LLM_PROVIDER`, the keys, base URLs and models) set the first Admin's alone, as a per-user Plugin Setting's env var does, and never become another User's, whatever Shared AI says. A User's own LLM Provider, once it has its key, base URL or sign-in, always wins over the shared one; the Fallback Provider and Vision Models are part of whichever LLM Provider answers. Nothing server-wide (the Daily Valuation job and the other scheduled work) calls an LLM Provider, so none needs one.
- Building Invite (#70) settled what this ADR left open about invite links: an invite works only while Sign-up mode is Invite, so switching to Closed stops every outstanding link (until it is Invite again); its token, like an API Token, is shown once and stored only as a hash; and the User it makes chose their own password, so has none to change at first sign-in.
- Building Open (#71) settled what this ADR left open about its limits. The maximum number of Users counts every User, disabled ones too, and stops only sign-up: an Admin can still add Users beyond it. The 5 an hour per address count tries, not accounts made, once a try is acceptable enough to have its password hashed, so a taken username counts and the limit also bounds the hashing a stranger can cause; a full server refuses before counting. The web app relays the browser's `X-Forwarded-For` to the sign-up route, as its `/api` proxy does, so `TRUST_PROXY` tells addresses apart there too. A User who signs up gets what an invited one does and nothing of the server's: no Admin powers, and no LLM Provider unless Shared AI is on, which is why Settings › Users' warning mentions it.
- Ending the `API_KEY` grace period (#72) settled which routes are "shared": the ones that were never behind the API key, market data (`/api`'s keyless market routes) and health (`/api/status`, `/api/version`), plus the auth API, which the web app calls before anyone signs in. Every route behind `requireApiKey` reads or changes a User's data or acts as a User (an Admin's server-wide Settings and Users list included, since only an Admin may change them), so a call with `API_KEY` and no User is refused there with 401 and a message naming API Tokens. An Admin's script reaches the server's Settings with that Admin's API Token.
- CONTEXT.md replaces **Owner Account** with **User** and **Admin**, and gains **Sign-up mode** and **API Token**; **Web Session**, **Workspace**, **Setup Wizard**, **Setting**, **Marker** and **Trading Switch** are updated.
