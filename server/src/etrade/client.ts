import { buildAuthorizationHeader } from "./oauth1.js";

// Matches the FETCH_TIMEOUT_MS convention used by every other outbound-provider
// module (binance.ts, coingecko.ts, fred.ts, ...) -- without it, a hung E*TRADE
// sandbox host would hang the Express handler (POST /connect, /callback,
// /disconnect) indefinitely instead of failing fast.
const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

// E*TRADE's sandbox API host (ADR-free convention note: configurable rather than
// hardcoded so switching to production later -- https://api.etrade.com -- is a config
// change, not a code change). See .env.example.
const DEFAULT_BASE_URL = "https://apisb.etrade.com";
// E*TRADE's hosted OAuth authorization page -- always a production host, even for a
// sandbox consumer key/token pair (confirmed against E*TRADE's own docs and multiple
// third-party integration writeups; see this module's accompanying research notes).
const DEFAULT_AUTHORIZE_URL = "https://us.etrade.com/e/t/etws/authorize";

function baseUrl(): string {
  return (process.env.ETRADE_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
}

function authorizeBaseUrl(): string {
  return process.env.ETRADE_AUTHORIZE_URL ?? DEFAULT_AUTHORIZE_URL;
}

/** Thrown when E*TRADE's API responds with a non-2xx status, or with a 2xx body
 * that's missing fields this client requires (e.g. a request_token response with
 * no oauth_token). `status` is the HTTP status E*TRADE returned, or 502 for the
 * latter "malformed success body" case. */
export class EtradeApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "EtradeApiError";
  }
}

/**
 * Signs and sends one GET request against E*TRADE's API. Every OAuth 1.0a endpoint
 * E*TRADE documents (request_token, access_token, revoke_access_token) is GET with
 * every oauth_* parameter carried in the `Authorization` header -- confirmed against
 * E*TRADE's own sandbox API docs (apisb.etrade.com/docs/api/authorization/*), which
 * list GET for all three despite OAuth 1.0a's token endpoints commonly being POST
 * elsewhere. No request body or query string is ever needed for these calls.
 */
async function etradeGet(
  url: string,
  options: { token?: string; tokenSecret?: string; extraOAuthParams?: Record<string, string>; headers?: Record<string, string> } = {}
): Promise<Response> {
  const consumerKey = process.env.ETRADE_CONSUMER_KEY ?? "";
  const consumerSecret = process.env.ETRADE_CONSUMER_SECRET ?? "";
  const authorization = buildAuthorizationHeader({
    method: "GET",
    url,
    consumerKey,
    consumerSecret,
    token: options.token,
    tokenSecret: options.tokenSecret,
    extraOAuthParams: options.extraOAuthParams,
  });
  const res = await fetch(url, {
    method: "GET",
    headers: { Authorization: authorization, ...options.headers },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new EtradeApiError(res.status, `E*TRADE request to ${url} failed (${res.status})${detail ? `: ${detail}` : ""}`);
  }
  return res;
}

export interface EtradeRequestToken {
  token: string;
  tokenSecret: string;
}

/** Step 1 of the OAuth 1.0a "out-of-band" flow: obtains a request token. `oauth_callback`
 * is always "oob" -- E*TRADE shows the user a verification code on its own hosted page
 * rather than redirecting back to a callback URL, which this issue's UI pastes back in. */
export async function getRequestToken(): Promise<EtradeRequestToken> {
  const url = `${baseUrl()}/oauth/request_token`;
  const res = await etradeGet(url, { extraOAuthParams: { oauth_callback: "oob" } });
  const body = new URLSearchParams(await res.text());
  const token = body.get("oauth_token");
  const tokenSecret = body.get("oauth_token_secret");
  if (!token || !tokenSecret) {
    throw new EtradeApiError(502, "E*TRADE request_token response is missing oauth_token/oauth_token_secret");
  }
  return { token, tokenSecret };
}

/** Step 2: the URL the user's browser must navigate to directly (this server never
 * calls it) to see E*TRADE's hosted authorization page and out-of-band verification code. */
export function buildAuthorizeUrl(requestToken: string): string {
  const key = encodeURIComponent(process.env.ETRADE_CONSUMER_KEY ?? "");
  return `${authorizeBaseUrl()}?key=${key}&token=${encodeURIComponent(requestToken)}`;
}

export interface EtradeAccessToken {
  token: string;
  tokenSecret: string;
}

/** Step 3: exchanges the request token plus the user-supplied verifier for a
 * long-lived access token. */
export async function getAccessToken(
  requestToken: string,
  requestTokenSecret: string,
  verifier: string
): Promise<EtradeAccessToken> {
  const url = `${baseUrl()}/oauth/access_token`;
  const res = await etradeGet(url, {
    token: requestToken,
    tokenSecret: requestTokenSecret,
    extraOAuthParams: { oauth_verifier: verifier },
  });
  const body = new URLSearchParams(await res.text());
  const token = body.get("oauth_token");
  const tokenSecret = body.get("oauth_token_secret");
  if (!token || !tokenSecret) {
    throw new EtradeApiError(502, "E*TRADE access_token response is missing oauth_token/oauth_token_secret");
  }
  return { token, tokenSecret };
}

/** Revokes an access token with E*TRADE. Callers should still clear the local link
 * even if this throws -- see routes/etrade.ts's disconnect handler. */
export async function revokeAccessToken(accessToken: string, accessTokenSecret: string): Promise<void> {
  const url = `${baseUrl()}/oauth/revoke_access_token`;
  await etradeGet(url, { token: accessToken, tokenSecret: accessTokenSecret });
}

export interface EtradeAccount {
  accountId: string;
  accountIdKey: string;
  accountDesc?: string;
}

/** E*TRADE's JSON responses routinely return a one-item collection as a bare object
 * instead of a one-element array (confirmed for AccountListResponse.Accounts.Account,
 * and assumed to hold for PortfolioResponse.AccountPortfolio and its nested Position
 * too, since E*TRADE's XML-derived JSON serialization applies the same rule
 * everywhere) -- normalized to an array here regardless, so every caller can just map
 * over the result without a special case for "exactly one." */
function normalizeToArray(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") return [raw];
  return [];
}

/** Step 4 (same callback round-trip as the access-token exchange -- see
 * routes/etrade.ts's POST /callback): lists the accounts linked to this access token,
 * so a concrete `accountIdKey` can be stored as "the linked account identifier" the
 * acceptance criteria require. If more than one account comes back, the caller (the
 * /callback route) picks the first -- no multi-account picker in this ticket. */
export async function listAccounts(accessToken: string, accessTokenSecret: string): Promise<EtradeAccount[]> {
  const url = `${baseUrl()}/v1/accounts/list`;
  const res = await etradeGet(url, { token: accessToken, tokenSecret: accessTokenSecret, headers: { Accept: "application/json" } });
  const data = (await res.json()) as any;
  const raw = normalizeToArray(data?.AccountListResponse?.Accounts?.Account);
  return raw.map((a: any) => ({
    accountId: String(a.accountId),
    accountIdKey: String(a.accountIdKey),
    accountDesc: typeof a.accountDesc === "string" ? a.accountDesc : undefined,
  }));
}

export interface EtradePosition {
  symbol: string;
  quantity: number;
  pricePaid: number;
  marketValue: number;
  totalGain?: number;
  totalGainPct?: number;
  // Option-position fields (issue #95's E*TRADE reconciliation check), all optional
  // and parsed defensively below -- an equity Position simply won't have them.
  // Confirmed against E*TRADE's own current Portfolio API docs
  // (apisb.etrade.com/docs/api/account/api-portfolio-v1.html): Product.securityType
  // is one of BOND/EQ/INDX/MF/MMF/OPTN/INVALID; Product.callPut is CALL/PUT;
  // Product.strikePrice is numeric; Product.expiryYear/expiryMonth/expiryDay are the
  // three separate int fields assembled into expirationDate below; Position.
  // positionType is LONG/SHORT (shown in the docs' own sample response, not
  // enumerated in its field table, but this is the only long/short field on
  // Position -- not to be confused with the unrelated positionIndicator enum
  // TYPE1/TYPE2/TYPE5/UNDEFINED, which has nothing to do with Credit Spread leg side).
  securityType?: "EQ" | "OPTN" | string; // pass through whatever E*TRADE sends; don't throw on an unrecognized value
  callPut?: "CALL" | "PUT";
  strikePrice?: number;
  /** Assembled "YYYY-MM-DD" from Product.expiryYear/expiryMonth/expiryDay (zero-padded), to
   * match this app's own CreditSpreadPosition.expiration format -- undefined when those
   * fields are absent (equities). */
  expirationDate?: string;
  positionType?: "LONG" | "SHORT";
}

/** Zero-pads a 1- or 2-digit month/day to "MM"/"DD" for the assembled expirationDate
 * below -- E*TRADE's expiryMonth/expiryDay are plain ints (e.g. 1 for January), not
 * already zero-padded, unlike this app's own "YYYY-MM-DD" CreditSpreadPosition.expiration
 * convention. */
function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Builds the "YYYY-MM-DD" expirationDate field from Product's three separate expiry
 * ints, or undefined if any of them is absent/non-numeric (e.g. an equity Position,
 * which has no expiry fields at all) -- deliberately doesn't throw on a partial/missing
 * triplet, per this module's "parse defensively, equities won't have these" convention. */
function toExpirationDate(product: any): string | undefined {
  const year = Number(product?.expiryYear);
  const month = Number(product?.expiryMonth);
  const day = Number(product?.expiryDay);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) return undefined;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function toEtradePosition(raw: any): EtradePosition {
  const product = raw?.Product;
  // Uppercased so a strict string comparison against this app's own (always-uppercase,
  // per routes/etrade.ts's /reconcile-position) symbols can't miss a match purely over
  // casing, however unlikely E*TRADE is to actually send lowercase.
  const symbol = (
    (typeof product?.symbol === "string" && product.symbol) ||
    (typeof raw?.symbolDescription === "string" && raw.symbolDescription) ||
    ""
  ).toUpperCase();
  return {
    symbol,
    quantity: Number(raw?.quantity),
    pricePaid: Number(raw?.pricePaid),
    marketValue: Number(raw?.marketValue),
    totalGain: raw?.totalGain !== undefined ? Number(raw.totalGain) : undefined,
    totalGainPct: raw?.totalGainPct !== undefined ? Number(raw.totalGainPct) : undefined,
    securityType: typeof product?.securityType === "string" ? product.securityType : undefined,
    callPut: product?.callPut === "CALL" || product?.callPut === "PUT" ? product.callPut : undefined,
    strikePrice: product?.strikePrice !== undefined ? Number(product.strikePrice) : undefined,
    expirationDate: toExpirationDate(product),
    positionType: raw?.positionType === "LONG" || raw?.positionType === "SHORT" ? raw.positionType : undefined,
  };
}

// E*TRADE's portfolio endpoint paginates past a per-page cap (commonly cited as 50
// positions/page elsewhere in third-party integration writeups -- not confirmed as
// officially documented) via `totalPages` in the response body and a `pageNumber`
// query param for subsequent pages. This cap stops the loop regardless of what
// `totalPages` claims, so a malformed/unexpected response can't cause a runaway
// fetch loop -- 10 pages * 50 is already far beyond a plausible retail account.
const MAX_PORTFOLIO_PAGES = 10;

export interface EtradePortfolio {
  positions: EtradePosition[];
  /** True when the account reported more pages than MAX_PORTFOLIO_PAGES let this
   * function fetch -- callers must surface this rather than silently presenting a
   * partial list as the complete one. */
  truncated: boolean;
}

/** Fetches every page of the linked account's live E*TRADE positions (issue #4).
 * Read-only passthrough -- doesn't touch this app's own manual portfolios/transactions
 * tables (that's issue #5's job). */
export async function getPortfolio(
  accessToken: string,
  accessTokenSecret: string,
  accountIdKey: string
): Promise<EtradePortfolio> {
  const positions: EtradePosition[] = [];
  let totalPages = 1;
  let pageNumber = 1;
  for (; pageNumber <= totalPages && pageNumber <= MAX_PORTFOLIO_PAGES; pageNumber++) {
    const url = `${baseUrl()}/v1/accounts/${accountIdKey}/portfolio?pageNumber=${pageNumber}`;
    const res = await etradeGet(url, { token: accessToken, tokenSecret: accessTokenSecret, headers: { Accept: "application/json" } });
    const data = (await res.json()) as any;
    const portfolio = normalizeToArray(data?.PortfolioResponse?.AccountPortfolio)[0] as any;
    if (!portfolio) continue;
    for (const rawPosition of normalizeToArray(portfolio.Position)) {
      positions.push(toEtradePosition(rawPosition));
    }
    const claimedTotalPages = Number(portfolio.totalPages);
    if (Number.isFinite(claimedTotalPages) && claimedTotalPages > totalPages) {
      totalPages = claimedTotalPages;
    }
  }
  const truncated = pageNumber <= totalPages;
  if (truncated) {
    console.warn(
      `E*TRADE portfolio for account ${accountIdKey} reports ${totalPages} pages, more than the ${MAX_PORTFOLIO_PAGES}-page cap -- returning a truncated position list.`
    );
  }
  return { positions, truncated };
}
