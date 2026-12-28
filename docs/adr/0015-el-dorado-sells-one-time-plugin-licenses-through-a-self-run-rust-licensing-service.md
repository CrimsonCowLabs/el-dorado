---
status: accepted
---

# El Dorado sells one-time plugin licenses through a self-run Rust licensing service, with Polar for billing only

ADR-0008 puts the paid value of a Plugin in a hosted API, because a license check on the user's machine can be deleted by anyone with the source. ADR-0010 gives each customer one account-wide License Key whose entitlements live on the hosted side. Neither says who mints the key, where the service runs, or how people pay. The private paid-plugins epic assumed a monthly or annual subscription, Polar's License Keys benefit as the key, and a cap of 3 activations. This ADR replaces those assumptions.

Three things changed:

- **The brand.** This fork becomes **El Dorado**, a Crimson Cow Labs product sold on localfile.studio. That site is already approved with Polar, and its voice is "Software you own. Files you keep." It is anti-subscription.
- **The price model.** A Plugin is bought once and is the buyer's **for the lifetime of the product**. There are no renewals. Buyers add Plugins by buying them.
- **Polar's keys don't fit ADR-0010.** Polar issues one license key per customer per License Keys benefit and always generates the value itself. Buying a second Plugin would mean a second key, which breaks the one-key-per-account rule.

## Decision

**Our own service mints the License Key; Polar only takes payment.** The **Licensing Service** is a Rust binary (axum, tokio, sqlx on SQLite in WAL mode, embedded migrations, `tower_governor` for rate limits). It lives in a `service/` crate in the private plugins repo. It owns accounts, keys, entitlements and key rotation. Polar products carry **no** License Keys benefit.

**Keys.** A key is `eld_` followed by 32 random bytes in base32. The service stores only `sha256(key)` and the last 4 characters. Keys are opaque, not signed tokens: the service is the only place a key is checked, and the check is one SQLite lookup.

**Buying.** localfile.studio stays the storefront, but its El Dorado Buy form posts to `api.localfile.studio/v1/checkout` instead of linking to a static Polar checkout. The form has an optional field for an existing License Key.
- **No key pasted:** the service mints a new account.
- **Key pasted:** the service finds the account the key belongs to.

Either way, it creates a Polar checkout session with the account ID as `external_customer_id` and redirects to it. Polar's success URL is `localfile.studio/el-dorado/thank-you?checkout_id={CHECKOUT_ID}`. That page fetches the key from the service once. The first fetch reveals it; later fetches show only the last 4 characters. The key is also emailed through **Resend**. `/recover` takes an email address and sends a link that **rotates** the key and shows the new one.

**Entitlements come from orders.** Each Polar product lists the Plugins it unlocks in its metadata (`entitlements: congress-pro`). A bundle is just a product that lists several.
- `order.paid` grants those Plugins.
- A full `order.refunded` revokes them.
- Webhooks are verified with Standard Webhooks and deduplicated on `webhook-id`.
- A reconciler re-reads each account's orders from Polar at startup and every few hours. Polar disables an endpoint after 10 consecutive failed deliveries, so the reconciler covers any time the service host is offline.

**One service, every Plugin.** Licensing and each paid Plugin's hosted routes (`/v1/<plugin>/…`) are one binary. An entitlement middleware checks the bearer key on each request. 401/403 keep the meaning the core's proxy already expects (ADR-0008).

**No activation cap.** The core sends no instance ID, and adding one would put licensing code in the MIT core. Fair use is instead a per-key limit of **60 requests a minute with a burst of 120**, stated in the purchase terms. The service also logs a daily count of distinct IPs per key, as a signal of key sharing to look at by hand. Nothing acts on it automatically.

**Where it runs.** The service runs in Docker on the maintainer's always-on workstation. It publishes its port only on that machine's Tailscale IP. A Caddy block on `vps` (the VPS that already serves localfile.studio, in its `caddy-net` Caddy) proxies `api.localfile.studio` to it over Tailscale. Cloudflare sits in front of the VPS. The service reads the client IP from `CF-Connecting-IP`, and only on requests that come from Caddy. Only `/v1/*`, the checkout, thank-you and recovery endpoints, and `/webhooks/polar` are exposed.

**Backups stay at home, off the host.** A nightly `sqlite3 .backup` and frequent snapshots go to `ubuntu-macmini` over Tailscale, and a copy is also kept on the host's own disk. If the database is lost, accounts and entitlements can be rebuilt from Polar through `external_customer_id`. Keys can't be, because only their hashes are stored, so every customer would be emailed a rotated key.

**Bundles.** There is no all-Plugins suite while there are fewer than 3 Plugins. After that, a bundle covers the Plugins that exist when it is bought. Later Plugins are sold separately.

**End of life.** If El Dorado or a paid Plugin is discontinued, buyers get at least 12 months' notice. The hosted service's source and a final data export are then released, so buyers can run it themselves. This is written into the purchase terms.

**Names.** With the rebrand the core renames:

| Today | El Dorado |
|---|---|
| `OPENTERMINAL_LICENSE_KEY` | `ELDORADO_LICENSE_KEY` |
| `OPENTERMINAL_PLUGIN_<ID>_<KEY>` | `ELDORADO_PLUGIN_<ID>_<KEY>` |
| `openterminal.config.json` | `eldorado.config.json` |
| `@openterminal/plugin-api` | `@crimsoncowlabs/el-dorado-plugin-api` (public on npm) |

There is no fallback to the old names, because nobody else runs this fork. The repo moves to `CrimsonCowLabs/el-dorado`. It is created fresh and detached from the fork network, keeping ErTasselli's MIT notice as MIT requires. The private plugins repo moves to `CrimsonCowLabs/el-dorado-plugins`.

## Considered options

- **Polar issues the keys.** Rejected: there would be one key per benefit, and we couldn't choose the key value, so ADR-0010's one key per account wouldn't hold.
- **Subscription pricing.** Rejected: it doesn't fit the localfile.studio brand. One-time pricing is affordable because the hosted data is small and LLM inference runs on the buyer's own provider.
- **Honor-system downloads, like Moto Journal.** Rejected: there would be no hosted value to protect, and that drops ADR-0008's premise.
- **Running the service on a VPS.** Rejected for now: `vps` has about 1 GiB of memory free and is using swap, and `ccl-vps` has about 2.5 GiB. Neither leaves much room once ingestion jobs arrive. The workstation has the headroom, and the same setup has already worked for other projects. The cost: when the workstation is down, paid Plugins show "unreachable" and webhooks queue, and the reconciler catches up once it's back.
- **Off-site backups (Litestream to object storage).** Rejected: the maintainer wants backups to stay local.
- **A 3-activation cap.** Rejected; see "No activation cap".

## Consequences

- This supersedes ADR-0010's suite-as-entitlement rule and the subscription, Polar License Keys benefit and activation-cap parts of the private paid-plugins epic. ADR-0008 and the rest of ADR-0010 stand: the core still carries no licensing code and only forwards the key.
- localfile.studio's CLAUDE.md rule "Do not attach License Keys" stays true. El Dorado products differ from the others only in that checkout goes through the service.
- The El Dorado product page is rewritten to describe this fork. Its earlier promises (a Rust desktop binary, Telegram control, crypto whale flow, prediction markets) move to a roadmap of future Plugins.
- The §13107 legal gate still blocks congress-pro. The Licensing Service is plugin-agnostic, and whichever Plugin clears first uses it.
- "No fallback to the old names" has one deliberate exception: the web app moves the browser's saved workspace and Tour progress from their old localStorage keys to the new `eldorado-*` keys once, on first load (#13), so an existing layout isn't lost.

## Amendment (ADR-0028): a paid Plugin is built only on data that is free to collect

A one-time price pays once, but a Plugin's hosted routes keep running for the lifetime of the product. The pricing above holds up because the hosted data is small and LLM inference runs on the buyer's own LLM Provider. It wouldn't hold up if a Plugin depended on a licensed data feed billed every month. So a paid Plugin is built only on data that is free or cheap to collect: government portals, SEC EDGAR filings and our own computation over them. A Plugin that would need a recurring licensed feed isn't built. El Dorado never licenses market data at all: real-time quotes and option chains come from the User's own Broker (ADR-0028).
