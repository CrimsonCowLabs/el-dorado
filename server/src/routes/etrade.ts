import { Router } from "express";
import { z } from "zod";
import { db } from "../db.js";
import { hasEtradeCredentials, missingEtradeCredentialHint } from "../etrade/credentials.js";
import {
  buildAuthorizeUrl,
  EtradeApiError,
  getAccessToken,
  getPortfolio,
  getRequestToken,
  listAccounts,
  revokeAccessToken,
} from "../etrade/client.js";
import { etDateKey } from "../scheduler.js";
import { parseNumericQueryParam } from "../queryParsing.js";
import { creditSpreadMatchesEtradePositions, legsForCreditSpread } from "../etrade/reconciliation.js";

export const etradeRouter = Router();

const PROVIDER = "etrade";

interface BrokerageLinkRow {
  provider: string;
  status: "pending" | "connected";
  request_token: string | null;
  request_token_secret: string | null;
  access_token: string | null;
  access_token_secret: string | null;
  account_id_key: string | null;
  updated_at: string;
}

function getLink(): BrokerageLinkRow | undefined {
  return db.prepare("SELECT * FROM brokerage_links WHERE provider = ?").get(PROVIDER) as BrokerageLinkRow | undefined;
}

const upsertPending = db.prepare(
  `INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, access_token, access_token_secret, account_id_key, updated_at)
   VALUES (@provider, 'pending', @request_token, @request_token_secret, NULL, NULL, NULL, datetime('now'))
   ON CONFLICT(provider) DO UPDATE SET
     status = 'pending',
     request_token = @request_token,
     request_token_secret = @request_token_secret,
     access_token = NULL,
     access_token_secret = NULL,
     account_id_key = NULL,
     updated_at = datetime('now')`
);

const markConnected = db.prepare(
  `UPDATE brokerage_links SET
     status = 'connected',
     request_token = NULL,
     request_token_secret = NULL,
     access_token = @access_token,
     access_token_secret = @access_token_secret,
     account_id_key = @account_id_key,
     updated_at = datetime('now')
   WHERE provider = @provider`
);

const deleteLink = db.prepare("DELETE FROM brokerage_links WHERE provider = ?");

/** A live 401 from E*TRADE proves the stored token is already dead *today* -- not just
 * "past midnight ET" (the only case `isPastEtradeDailyExpiry` otherwise detects). Without
 * this, the link row would keep reading status='connected' with today's `updated_at`, so
 * GET /status (and every future GET /positions call) would keep reporting "connected"
 * until the next ET midnight, even though this request already proved otherwise. Forcing
 * `updated_at` to an always-past sentinel reuses the existing date-comparison expiry check
 * instead of adding a new DB column or status value. */
const markExpiredNow = db.prepare("UPDATE brokerage_links SET updated_at = '1970-01-01 00:00:00' WHERE provider = ?");

/** `updated_at` is stored via sqlite's `datetime('now')`, which is UTC but formatted
 * as "YYYY-MM-DD HH:MM:SS" with no "T"/timezone suffix -- `new Date(...)` on that raw
 * string parses as local time in Node, not UTC, silently shifting the ET-day
 * comparison below by the server's own UTC offset. Make it an explicit UTC string first. */
function parseSqliteUtcTimestamp(raw: string): Date {
  return new Date(`${raw.replace(" ", "T")}Z`);
}

/** E*TRADE access tokens always expire at midnight US Eastern regardless of activity
 * (a separate, unconditional expiry from the 2-hour idle timeout that #4/#5's own
 * polling will need to handle via E*TRADE's Renew Access Token API) -- every link
 * that's still marked 'connected' from a prior ET calendar day is already dead at
 * E*TRADE, even though nothing in this app has tried to use it yet. */
function isPastEtradeDailyExpiry(link: BrokerageLinkRow, now: Date): boolean {
  return etDateKey(parseSqliteUtcTimestamp(link.updated_at)) !== etDateKey(now);
}

/** Shared three-way branch behind both GET /status and GET /positions, so the two
 * routes can never drift on what "connected" means. */
function resolveLinkStatus(
  link: BrokerageLinkRow | undefined,
  now: Date
): { status: "not_connected" | "pending" | "connected" | "expired"; accountIdKey?: string } {
  if (!link) return { status: "not_connected" };
  if (link.status !== "connected") return { status: "pending" };
  if (isPastEtradeDailyExpiry(link, now)) return { status: "expired" };
  return { status: "connected", accountIdKey: link.account_id_key ?? undefined };
}

/** POST /connect: issues an E*TRADE OAuth 1.0a request token and returns the
 * authorize URL the frontend itself opens/navigates to -- this route never redirects
 * server-side, since the user's browser (not this server) must land on E*TRADE's
 * hosted authorization page. */
etradeRouter.post("/connect", async (_req, res) => {
  if (!hasEtradeCredentials()) {
    return res.status(400).json({ error: missingEtradeCredentialHint() });
  }
  const existing = getLink();
  if (existing?.status === "connected" && !isPastEtradeDailyExpiry(existing, new Date())) {
    return res.status(409).json({ error: "Already connected to E*TRADE. Disconnect first before reconnecting." });
  }
  try {
    const { token, tokenSecret } = await getRequestToken();
    upsertPending.run({ provider: PROVIDER, request_token: token, request_token_secret: tokenSecret });
    res.json({ authorizeUrl: buildAuthorizeUrl(token) });
  } catch (err) {
    res.status(502).json({ error: `Failed to start the E*TRADE connection: ${(err as Error).message}` });
  }
});

const callbackSchema = z.object({ verifier: z.string().min(1) });

/** POST /callback: completes the handshake with the user's pasted-back out-of-band
 * verification code. Exchanges it for an access token, then immediately calls
 * listAccounts in the same request to get the "linked account identifier" the
 * acceptance criteria require -- if that second call fails, the whole callback is
 * treated as failed (no half-connected row with an access token but no account id):
 * the row is left as 'pending' so the user can retry with a fresh verifier. */
etradeRouter.post("/callback", async (req, res) => {
  if (!hasEtradeCredentials()) {
    return res.status(400).json({ error: missingEtradeCredentialHint() });
  }
  const parsed = callbackSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });

  const link = getLink();
  if (!link || link.status !== "pending" || !link.request_token || !link.request_token_secret) {
    return res.status(404).json({ error: "No pending E*TRADE connection to complete. Start with POST /connect first." });
  }

  try {
    const accessToken = await getAccessToken(link.request_token, link.request_token_secret, parsed.data.verifier);
    const accounts = await listAccounts(accessToken.token, accessToken.tokenSecret);
    const accountIdKey = accounts[0]?.accountIdKey;
    if (!accountIdKey) {
      return res.status(502).json({ error: "E*TRADE returned no linked accounts for this access token." });
    }
    markConnected.run({
      provider: PROVIDER,
      access_token: accessToken.token,
      access_token_secret: accessToken.tokenSecret,
      account_id_key: accountIdKey,
    });
    res.json({ connected: true, accountIdKey });
  } catch (err) {
    // Deliberately leaves the row as 'pending' (not deleted/overwritten) -- the request
    // token is still valid until the user retries with a corrected/fresh verifier.
    res.status(502).json({ error: `Failed to complete the E*TRADE connection: ${(err as Error).message}` });
  }
});

/** GET /status: read-only -- no auth-flow side effects, safe to poll from the UI. */
etradeRouter.get("/status", (_req, res) => {
  const configured = hasEtradeCredentials();
  const link = getLink();
  // JSON.stringify/res.json drops undefined-valued keys, so this produces the exact
  // same {configured, status} shape as before for every non-connected case.
  res.json({ configured, ...resolveLinkStatus(link, new Date()) });
});

/** GET /positions: read-only live passthrough to E*TRADE's portfolio endpoint for the
 * linked account (issue #4) -- no caching, no feeding into this app's own manual
 * portfolios/transactions tables (that's issue #5's job). Mirrors /status's philosophy
 * of always 200ing for every "normal" non-connected state, and only 502ing for a
 * genuine unexpected failure. */
etradeRouter.get("/positions", async (_req, res) => {
  const configured = hasEtradeCredentials();
  const link = getLink();
  const resolved = resolveLinkStatus(link, new Date());
  if (resolved.status !== "connected") {
    return res.json({ configured, status: resolved.status });
  }
  try {
    const { positions, truncated } = await getPortfolio(link!.access_token!, link!.access_token_secret!, resolved.accountIdKey!);
    res.json({ configured, status: "connected", accountIdKey: resolved.accountIdKey, positions, truncated });
  } catch (err) {
    // A live 401 means E*TRADE has already killed this token (the 2-hour idle timeout,
    // most likely, since the daily midnight-ET expiry is already caught above by
    // isPastEtradeDailyExpiry) -- remap to the same "expired" status the UI already
    // knows how to show, rather than a generic failure.
    if (err instanceof EtradeApiError && err.status === 401) {
      markExpiredNow.run(PROVIDER);
      return res.json({ configured, status: "expired" });
    }
    res.status(502).json({ error: `Failed to load E*TRADE positions: ${(err as Error).message}` });
  }
});

/** GET /reconcile-position (issue #95): reconciliation-only check for one open Credit
 * Spread Position -- do both Legs still appear among the linked E*TRADE account's live
 * positions (#4)? Never used to compute credit, P&L, or the recommended action itself
 * (those stay on OpenTerminal's own ledger, routes/portfolio.ts's evaluate-credit-spread
 * route) -- this route only answers "does it still look like it's actually on at the
 * broker." Lives here, not routes/portfolio.ts, to keep every "ask E*TRADE something"
 * capability in one file (no cross-route-file import).
 *
 * Query params only (no request body for a GET), parsed the same manual way --
 * including the same `.trim() !== ""` empty-string guard for numeric params -- as
 * routes/portfolio.ts's evaluate-credit-spread route (see that route's own comment on
 * why Number("") can't be trusted to parse as NaN). Mirrors GET /positions's exact
 * "resolve link status, short-circuit for every non-connected case, call a live E*TRADE
 * function when connected, remap a 401 to markExpiredNow + status: 'expired', 502 on any
 * other failure" shape. */
etradeRouter.get("/reconcile-position", async (req, res) => {
  const symbol = typeof req.query.symbol === "string" ? req.query.symbol.toUpperCase() : null;
  const expiration = typeof req.query.expiration === "string" ? req.query.expiration : null;
  const shortStrike = parseNumericQueryParam(req.query.shortStrike);
  const longStrike = parseNumericQueryParam(req.query.longStrike);
  const optionType = req.query.optionType === "CALL" || req.query.optionType === "PUT" ? req.query.optionType : null;

  if (!symbol) return res.status(400).json({ error: "symbol is required" });
  if (!expiration) return res.status(400).json({ error: "expiration is required" });
  if (isNaN(shortStrike)) return res.status(400).json({ error: "shortStrike is required and must be numeric" });
  if (isNaN(longStrike)) return res.status(400).json({ error: "longStrike is required and must be numeric" });
  if (!optionType) return res.status(400).json({ error: "optionType is required and must be exactly CALL or PUT" });

  const configured = hasEtradeCredentials();
  const link = getLink();
  const resolved = resolveLinkStatus(link, new Date());
  if (resolved.status !== "connected") {
    return res.json({ configured, status: resolved.status });
  }
  try {
    const { positions, truncated } = await getPortfolio(link!.access_token!, link!.access_token_secret!, resolved.accountIdKey!);
    const legs = legsForCreditSpread({ symbol, expiration, shortStrike, longStrike, optionType });
    const matches = creditSpreadMatchesEtradePositions(legs, positions);
    // A truncated fetch (the account has more pages of positions than this app's cap --
    // see getPortfolio) only undermines a "false" result: a missing leg might simply be
    // on a page this call never fetched, not actually gone. A "true" match found within
    // the fetched pages is trustworthy regardless. Surfaced so the UI can tell "doesn't
    // match" apart from "couldn't fully check" instead of flagging a still-open spread.
    res.json({ configured, status: "connected", matches, truncated });
  } catch (err) {
    if (err instanceof EtradeApiError && err.status === 401) {
      markExpiredNow.run(PROVIDER);
      return res.json({ configured, status: "expired" });
    }
    res.status(502).json({ error: `Failed to reconcile the credit spread position against E*TRADE: ${(err as Error).message}` });
  }
});

/** POST /disconnect: idempotent. Attempts to revoke the token with E*TRADE, but always
 * clears the local row regardless of whether the revoke call succeeds -- a user who
 * can't locally disconnect because E*TRADE's revoke endpoint is briefly down would be
 * worse than a token revoked slightly late, and this UI has no way to retry a stuck
 * "can't disconnect" state. */
etradeRouter.post("/disconnect", async (_req, res) => {
  const link = getLink();
  if (!link || link.status !== "connected" || !link.access_token || !link.access_token_secret) {
    deleteLink.run(PROVIDER);
    return res.json({ connected: false });
  }
  try {
    await revokeAccessToken(link.access_token, link.access_token_secret);
  } catch (err) {
    console.warn(`E*TRADE revoke_access_token failed (clearing the local link anyway): ${(err as Error).message}`);
  }
  deleteLink.run(PROVIDER);
  res.json({ connected: false });
});
