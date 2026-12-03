import { Router } from "express";
import { z } from "zod";
import { db } from "../db.js";
import { hasEtradeCredentials, missingEtradeCredentialHint } from "../etrade/credentials.js";
import {
  buildAuthorizeUrl,
  getAccessToken,
  getRequestToken,
  listAccounts,
  revokeAccessToken,
} from "../etrade/client.js";
import { etDateKey } from "../scheduler.js";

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
  if (!link) {
    return res.json({ configured, status: "not_connected" as const });
  }
  if (link.status === "connected") {
    if (isPastEtradeDailyExpiry(link, new Date())) {
      return res.json({ configured, status: "expired" as const });
    }
    return res.json({ configured, status: "connected" as const, accountIdKey: link.account_id_key ?? undefined });
  }
  res.json({ configured, status: "pending" as const });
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
