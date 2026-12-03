# Bargo's free Congress Trades API is primary for the daily Senate sync and a fallback tier for House, not a full source replacement

ADR-0006 found that EODHD's "free-signup-token" premise for a congress-trades fallback (#115) was false — the data
sits behind EODHD's paid ALL-IN-ONE plan, so #115 was left at `needs-triage` with no fallback tier implemented and
congress trades continuing to rely solely on the government-portal scanners from ADR-0005 (`houseClerk.ts` and
`senateefd.ts`). (As of this writing, ADR-0006 itself is still pending merge via PR #124 — `docs/adr/0006-*.md`
does not yet exist on `main`, which is also why this ADR is numbered 0007 rather than 0006: it reserves the next
slot so the two don't collide once both land.) This ADR proposes a different third-party candidate for that same
gap: Bargo's
Congress Trades API (https://www.bargo.ai/free-apis/congress), confirmed live 2026-12-02 as a free JSON REST API
(plus an MCP server) at `https://www.bargo.ai/free-apis/congress/v1`, with `GET /trades` (filters: `limit`, `page`,
`ticker`, `member`, `chamber`, `type`, `from`/`to`), plus `/trades/{ticker}`, `/members`, `/members/{slug}`,
`/stats`, and `/health`. Unlike EODHD, Bargo's free tier is genuinely free rather than a mismarketed paid gate:
keyless access (30 requests/100 rows per day per IP, no signup) and a free signup key (100 requests/1,000 rows per
day, no card required) both work today. Bargo is itself sourced from the official House Clerk Financial Disclosure
reports and Senate eFD Periodic Transaction Reports — the same primary sources ADR-0005 already prefers — rather
than being a scrape of a third-party aggregator like CapitolTrades, which is the specific ToS-risk category
ADR-0005 rejected that site for.

Bargo's free tier has a hard limit that EODHD's pricing gate didn't need us to reason about: it covers only the
last ~3 months of disclosed trades. That rules it out as a source for the historical backfill window (#111: current
plus prior calendar year), so it cannot be a full replacement for either government scanner. It is adopted with a
role split instead, scoped to where the 3-month window is actually sufficient:

- **Senate**: Bargo becomes the primary source for the daily/recent sync only (#112's recurring job, which only
  ever needs "what's new since yesterday" — comfortably inside 3 months). The existing `senateefd.ts` scraper
  remains the sole source for the historical backfill window (anything older than ~3 months). "Primary for Senate"
  means primary for ongoing sync, not a replacement of the scraper for backfill.
- **House**: Bargo becomes a fallback tier for `houseClerk.ts` — used only when the House Clerk bulk-file scan
  fails — not a primary source. Unlike Finnhub's or EODHD's paid-only gates, this tier needs no signup/env-var gate
  to be present in the fallback chain, since Bargo's keyless access works with zero signup.

Two terms on Bargo's page require explicit handling rather than being treated as implementation detail:

- **Attribution is a hard requirement, not optional polish.** Bargo's terms require "a visible, above-the-fold
  credit linking back to Bargo wherever you display the data" (CC BY-style). Any UI surface that can render
  Bargo-sourced trades — whether synced via the Senate primary tier or the House fallback tier — must carry that
  credit; this is a launch blocker for those surfaces, not a follow-up nice-to-have.
- **Redistribution is a judgment call, documented here so it isn't re-derived later.** Bargo's terms prohibit "bulk
  redistribution of the raw dataset" but permit building "derivative analyses." This project's ingest pipeline
  (`congressTradesIngest.ts`) persists normalized, deduped trades into its own DB, merged with independently-sourced
  House data, and serves them through its own API — not a passthrough of Bargo's raw response. We judge that to be
  a derivative analysis rather than raw-dataset redistribution. This is a judgment call, not an airtight legal
  conclusion, and should be revisited if Bargo's terms change or if a future surface starts exposing something
  closer to a raw dump of Bargo's data.

Several implementation-time gaps are known and intentionally left unresolved here, for #130/#131/#132 to resolve
against the live API rather than against this ADR's assumptions:

- The REST auth-header mechanism for a free signup key isn't documented on Bargo's page — only its MCP server
  config shows credential wiring, not the plain REST case.
- Bargo's trade schema has no `ownerType` field (self/spouse/dependent-child), unlike this project's existing
  `NormalizedCongressTrade` contract (see `ownerType: OwnerType` in `server/src/providers/houseClerk.ts` and
  `server/src/providers/senateefd.ts`, consumed by `congressTradesIngest.ts`). How to populate that field for
  Bargo-sourced rows — a default, an "unknown" value, or something else — is unresolved.
- The documented example `filing_portal` link was a generic House Clerk URL, not confirmed to resolve per-filing;
  whether it is reliably per-filing needs live verification before being surfaced as a trade-level link.

**Decision**: adopt Bargo as described above — primary for the daily/recent Senate sync (not backfill), fallback
tier for House (not primary), with mandatory attribution and the redistribution posture documented above. This is
the sourcing plan this project intends to use in place of EODHD for the scope ADR-0006 left at `needs-triage` on
#115; it does not itself relabel or close #115 — that tracker update, and the follow-through implementation, are
for #130/#131/#132.

**Consequence**: `senateefd.ts` keeps sole ownership of the Senate historical backfill window; `houseClerk.ts`
keeps primary ownership of House sync, with Bargo added only as its fallback; the Senate daily-sync path (#112) is
free to adopt Bargo as primary once implemented. Any surface rendering Bargo-sourced data must ship the required
attribution credit alongside it. The implementation tickets (#130 provider module, #131/#132 wiring) are responsible
for resolving the auth-header mechanism, the missing `ownerType`, and the `filing_portal` link-quality question
against the live API — this ADR intentionally leaves those open rather than guessing at them.
