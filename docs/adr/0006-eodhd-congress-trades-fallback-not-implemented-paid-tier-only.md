# EODHD congress-trades fallback (#115) is not implemented — its "free-signup-token" premise was wrong

ADR-0005 kept EODHD's "Congressional Trades API" (https://eodhd.com/financial-apis/congressional-trades-api) as the
one third-party source for congress trades, specifically *because* it was believed to have "a free-signup-token tier
rather than a hard paid tier", mirroring the optional, unconfigured-by-default role `FINNHUB_API_KEY` already plays
elsewhere in this project. Issue #115 ("Congress trades: EODHD optional fallback tier") was scoped on that premise:
wrap EODHD as a `withFallback` tier behind `EODHD_API_KEY`, same pattern as Finnhub, graceful no-op when unset.

Verifying EODHD's real API before writing any integration code (both this ADR's and #115's own instructions) shows
that premise is false:

- EODHD's pricing page (https://eodhd.com/pricing) lists "Congressional trades" under Company & Fund Data and marks
  it **not included** on Free, EOD Historical, EOD + Intraday, or Fundamentals — included only on **ALL-IN-ONE**.
- EODHD's own launch post for the API (https://eodhd.com/financial-apis-blog/introducing-the-congressional-trades-api)
  states plainly: "The Congressional Trades API is available now on the All-in-one plan."
- The documented endpoint itself (`GET https://eodhd.com/api/congressional-trades?api_token=...`, with `chamber`,
  `symbol`, `transaction_type`, date-range, and `page[limit]`/`page[offset]` filters, returning a `{data, meta,
  links}` envelope) is real and well-documented — this isn't a dead/unreachable API, just a gated one. A 403 from
  the endpoint is documented to mean "valid token, but the plan doesn't include Congressional Trades," which lines
  up with the pricing page.

In other words: EODHD's congress-trades data sits behind the exact same kind of paid-tier gate ADR-0005 already used
to reject Finnhub ($50-200/mo Fundamental tier), QuiverQuant ($30/mo Hobbyist), and Unusual Whales (trial-only, no
redistribution) — "free-ish optional-fallback elsewhere in this project" does not extend to this specific dataset,
just like it didn't for Finnhub's congressional-trading feature in ADR-0005's own analysis. The ADR's stated
reason for keeping EODHD no longer holds.

**Decision**: do not implement the EODHD fallback as scoped in #115 (a graceful-when-unconfigured keyed tier
mirroring Finnhub's free-tier role). Implementing it as written would misrepresent a paid dependency as an optional
free extra, and would contradict ADR-0005's own criteria the moment they're applied to EODHD's real pricing rather
than the secondhand claim ADR-0005 relied on.

**Consequence**: issue #115 is flagged back to a maintainer (re-labeled `needs-triage`, comment posted with this
finding) rather than closed unilaterally — whether to accept EODHD as a paid optional dependency (unlike every
other provider in `server/src/providers/`, none of which require a paid plan to be *present in the fallback chain
at all*, only to be *used*) is a product/cost decision, not a sourcing-fact decision this ADR can make on its own.
Absent a maintainer decision to pay for EODHD's All-in-one plan, the practical outcome mirrors ADR-0005's existing
disposition for Finnhub/QuiverQuant/Unusual Whales: no EODHD integration, and congress trades continues to rely
solely on the government-portal scanners (#109, #110) with no fallback tier for this specific feature.
