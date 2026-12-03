import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

// Route-level tests mock etrade/client.ts (the thin fetch-wrapping module), not raw
// fetch -- per this issue's brief, following portfolio.test.ts's own vi.mock pattern
// for isolating a route file to the one seam it actually exercises.
const {
  getRequestTokenMock,
  getAccessTokenMock,
  listAccountsMock,
  revokeAccessTokenMock,
  buildAuthorizeUrlMock,
  getPortfolioMock,
  EtradeApiErrorMock,
} = vi.hoisted(() => {
  class EtradeApiErrorMock extends Error {
    constructor(readonly status: number, message: string) {
      super(message);
      this.name = "EtradeApiError";
    }
  }
  return {
    getRequestTokenMock: vi.fn(),
    getAccessTokenMock: vi.fn(),
    listAccountsMock: vi.fn(),
    revokeAccessTokenMock: vi.fn(),
    buildAuthorizeUrlMock: vi.fn((token: string) => `https://us.etrade.com/e/t/etws/authorize?key=ck&token=${token}`),
    getPortfolioMock: vi.fn(),
    EtradeApiErrorMock,
  };
});
vi.mock("../etrade/client.js", () => ({
  getRequestToken: getRequestTokenMock,
  getAccessToken: getAccessTokenMock,
  listAccounts: listAccountsMock,
  revokeAccessToken: revokeAccessTokenMock,
  buildAuthorizeUrl: buildAuthorizeUrlMock,
  getPortfolio: getPortfolioMock,
  EtradeApiError: EtradeApiErrorMock,
}));

// db.ts reads DATA_DIR at import time and opens a real sqlite file there, so point it
// at a throwaway directory before dynamically importing db.js (and etrade.js, which
// imports it) -- matching portfolio.test.ts's exact DB-isolation convention.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let etradeRouter: (typeof import("./etrade.js"))["etradeRouter"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-etrade-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ etradeRouter } = await import("./etrade.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  process.env.ETRADE_CONSUMER_KEY = "test-consumer-key";
  process.env.ETRADE_CONSUMER_SECRET = "test-consumer-secret";
  db.prepare("DELETE FROM brokerage_links").run();
});

afterEach(() => {
  delete process.env.ETRADE_CONSUMER_KEY;
  delete process.env.ETRADE_CONSUMER_SECRET;
  vi.clearAllMocks();
});

function fakeRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function getHandler(path: string, method: "get" | "post" = "get") {
  const layer = (etradeRouter as any).stack.find((l: any) => l.route?.path === path && l.route?.methods?.[method]);
  if (!layer) throw new Error(`no route registered for ${method.toUpperCase()} ${path}`);
  return layer.route.stack[0].handle as (req: Request, res: Response, next: () => void) => unknown;
}

function body(res: Response) {
  return (res.json as any).mock.calls[0][0];
}

describe("GET /status", () => {
  it("reports not_connected and configured when credentials are set but there's no link row", async () => {
    const handler = getHandler("/status", "get");
    const req = {} as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "not_connected" });
  });

  it("reports configured: false when consumer credentials are missing", async () => {
    delete process.env.ETRADE_CONSUMER_KEY;
    const handler = getHandler("/status", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toMatchObject({ configured: false });
  });

  it("reports pending status while waiting for the verification code", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, updated_at) VALUES ('etrade', 'pending', 'rt', 'rts', datetime('now'))"
    ).run();
    const handler = getHandler("/status", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "pending" });
  });

  it("reports connected status with the stored accountIdKey", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    const handler = getHandler("/status", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "connected", accountIdKey: "abc123" });
  });

  it("reports expired (not connected) for a link last updated on a prior ET calendar day -- E*TRADE access tokens always die at midnight ET regardless of activity", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', '2020-01-01 12:00:00')"
    ).run();
    const handler = getHandler("/status", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "expired" });
  });
});

describe("POST /connect", () => {
  it("400s with a clear hint when E*TRADE credentials are not configured", async () => {
    delete process.env.ETRADE_CONSUMER_SECRET;
    const handler = getHandler("/connect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
    expect(body(res).error).toMatch(/ETRADE_CONSUMER_SECRET/);
  });

  it("issues a request token, stores a pending link row, and returns the authorize URL", async () => {
    getRequestTokenMock.mockResolvedValue({ token: "req-token", tokenSecret: "req-secret" });
    const handler = getHandler("/connect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.json).toHaveBeenCalledWith({ authorizeUrl: "https://us.etrade.com/e/t/etws/authorize?key=ck&token=req-token" });
    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get() as any;
    expect(row.status).toBe("pending");
    expect(row.request_token).toBe("req-token");
    expect(row.request_token_secret).toBe("req-secret");
  });

  it("502s when the request-token call to E*TRADE fails", async () => {
    getRequestTokenMock.mockRejectedValue(new Error("boom"));
    const handler = getHandler("/connect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
  });

  it("409s instead of overwriting an already-connected link, so the old access token is never silently orphaned at E*TRADE", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    const handler = getHandler("/connect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).toHaveBeenCalledWith(409);
    expect(getRequestTokenMock).not.toHaveBeenCalled();
    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get() as any;
    expect(row.status).toBe("connected");
    expect(row.access_token).toBe("at");
  });

  it("does not 409 when the existing 'connected' link has already crossed its daily ET expiry -- the old token is already dead, nothing to protect", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', '2020-01-01 12:00:00')"
    ).run();
    getRequestTokenMock.mockResolvedValue({ token: "req-token", tokenSecret: "req-secret" });
    const handler = getHandler("/connect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).not.toHaveBeenCalledWith(409);
    expect(getRequestTokenMock).toHaveBeenCalled();
    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get() as any;
    expect(row.status).toBe("pending");
  });
});

describe("POST /callback", () => {
  it("404s when there's no pending connection", async () => {
    const handler = getHandler("/callback", "post");
    const req = { body: { verifier: "123456" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it("400s on a missing/invalid verifier", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, updated_at) VALUES ('etrade', 'pending', 'rt', 'rts', datetime('now'))"
    ).run();
    const handler = getHandler("/callback", "post");
    const req = { body: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
  });

  it("exchanges the verifier for an access token, fetches accounts, and marks the link connected", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, updated_at) VALUES ('etrade', 'pending', 'rt', 'rts', datetime('now'))"
    ).run();
    getAccessTokenMock.mockResolvedValue({ token: "access-token", tokenSecret: "access-secret" });
    listAccountsMock.mockResolvedValue([
      { accountId: "1", accountIdKey: "key-1" },
      { accountId: "2", accountIdKey: "key-2" },
    ]);
    const handler = getHandler("/callback", "post");
    const req = { body: { verifier: "654321" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(getAccessTokenMock).toHaveBeenCalledWith("rt", "rts", "654321");
    // Picks the first account returned when more than one comes back -- no
    // multi-account picker in this ticket (documented simplification).
    expect(body(res)).toEqual({ connected: true, accountIdKey: "key-1" });

    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get() as any;
    expect(row.status).toBe("connected");
    expect(row.access_token).toBe("access-token");
    expect(row.access_token_secret).toBe("access-secret");
    expect(row.account_id_key).toBe("key-1");
    expect(row.request_token).toBeNull();
    expect(row.request_token_secret).toBeNull();
  });

  it("leaves the row pending (not half-connected) when listAccounts fails after a successful access-token exchange", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, updated_at) VALUES ('etrade', 'pending', 'rt', 'rts', datetime('now'))"
    ).run();
    getAccessTokenMock.mockResolvedValue({ token: "access-token", tokenSecret: "access-secret" });
    listAccountsMock.mockRejectedValue(new Error("accounts endpoint down"));
    const handler = getHandler("/callback", "post");
    const req = { body: { verifier: "654321" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get() as any;
    expect(row.status).toBe("pending");
    expect(row.access_token).toBeNull();
  });
});

describe("POST /disconnect", () => {
  it("is idempotent when there's no connected link", async () => {
    const handler = getHandler("/disconnect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).not.toHaveBeenCalledWith(400);
    expect(body(res)).toEqual({ connected: false });
    expect(revokeAccessTokenMock).not.toHaveBeenCalled();
  });

  it("revokes the token with E*TRADE and deletes the local link row", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'key-1', datetime('now'))"
    ).run();
    revokeAccessTokenMock.mockResolvedValue(undefined);
    const handler = getHandler("/disconnect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(revokeAccessTokenMock).toHaveBeenCalledWith("at", "ats");
    expect(body(res)).toEqual({ connected: false });
    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get();
    expect(row).toBeUndefined();
  });

  it("still deletes the local link row even when the revoke call to E*TRADE fails", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'key-1', datetime('now'))"
    ).run();
    revokeAccessTokenMock.mockRejectedValue(new Error("revoke endpoint down"));
    const handler = getHandler("/disconnect", "post");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ connected: false });
    const row = db.prepare("SELECT * FROM brokerage_links WHERE provider = 'etrade'").get();
    expect(row).toBeUndefined();
  });
});

describe("GET /positions", () => {
  it("short-circuits to not_connected without ever calling getPortfolio", async () => {
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "not_connected" });
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("short-circuits to pending without ever calling getPortfolio", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, updated_at) VALUES ('etrade', 'pending', 'rt', 'rts', datetime('now'))"
    ).run();
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "pending" });
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("short-circuits to expired (past the daily ET expiry) without ever calling getPortfolio", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', '2020-01-01 12:00:00')"
    ).run();
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "expired" });
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("returns the positions array for a successful connected call", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    const positions = [{ symbol: "AAPL", quantity: 10, pricePaid: 150, marketValue: 1800, totalGain: 300, totalGainPct: 20 }];
    getPortfolioMock.mockResolvedValue({ positions, truncated: false });
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(getPortfolioMock).toHaveBeenCalledWith("at", "ats", "abc123");
    expect(body(res)).toEqual({ configured: true, status: "connected", accountIdKey: "abc123", positions, truncated: false });
  });

  it("passes through truncated: true from getPortfolio so the UI can warn the account has more positions than were fetched", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockResolvedValue({ positions: [], truncated: true });
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(body(res)).toMatchObject({ truncated: true });
  });

  it("maps a 401 EtradeApiError from getPortfolio to {configured, status: 'expired'}, not a 502", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new EtradeApiErrorMock(401, "unauthorized"));
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).not.toHaveBeenCalledWith(502);
    expect(body(res)).toEqual({ configured: true, status: "expired" });
  });

  it("marks the local link expired on a 401, so a subsequent GET /status also reports expired instead of a stale 'connected'", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new EtradeApiErrorMock(401, "unauthorized"));
    const positionsHandler = getHandler("/positions", "get");
    await positionsHandler({} as Request, fakeRes(), () => {});

    const statusHandler = getHandler("/status", "get");
    const statusRes = fakeRes();
    await statusHandler({} as Request, statusRes, () => {});

    expect(body(statusRes)).toEqual({ configured: true, status: "expired" });
  });

  it("502s with an error field for any other thrown error", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new Error("boom"));
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
    expect(body(res).error).toMatch(/Failed to load E\*TRADE positions/);
  });

  it("502s with an error field for a non-401 EtradeApiError too", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new EtradeApiErrorMock(500, "server error"));
    const handler = getHandler("/positions", "get");
    const res = fakeRes();

    await handler({} as Request, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
  });
});

describe("GET /reconcile-position", () => {
  function reqWith(query: Record<string, string>): Request {
    return { query } as unknown as Request;
  }

  const validQuery = { symbol: "AAPL", expiration: "2026-01-16", shortStrike: "150", longStrike: "145", optionType: "PUT" };

  it("400s when symbol is missing", async () => {
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith({ ...validQuery, symbol: "" }), res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("400s when shortStrike is an empty string rather than parsing it as strike 0", async () => {
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith({ ...validQuery, shortStrike: "" }), res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
    expect(body(res).error).toMatch(/shortStrike/);
  });

  it("400s when optionType is missing or not exactly CALL/PUT", async () => {
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith({ ...validQuery, optionType: "BOTH" }), res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
    expect(body(res).error).toMatch(/optionType/);
  });

  it("short-circuits to not_connected without ever calling getPortfolio", async () => {
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "not_connected" });
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("short-circuits to pending without ever calling getPortfolio", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, request_token, request_token_secret, updated_at) VALUES ('etrade', 'pending', 'rt', 'rts', datetime('now'))"
    ).run();
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "pending" });
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("short-circuits to expired (past the daily ET expiry) without ever calling getPortfolio", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', '2020-01-01 12:00:00')"
    ).run();
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "expired" });
    expect(getPortfolioMock).not.toHaveBeenCalled();
  });

  it("returns matches: true for a connected call where both legs have a matching E*TRADE position", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockResolvedValue({
      positions: [
        {
          symbol: "AAPL",
          quantity: 1,
          pricePaid: 1,
          marketValue: 1,
          securityType: "OPTN",
          callPut: "PUT",
          strikePrice: 150,
          expirationDate: "2026-01-16",
          positionType: "SHORT",
        },
        {
          symbol: "AAPL",
          quantity: 1,
          pricePaid: 1,
          marketValue: 1,
          securityType: "OPTN",
          callPut: "PUT",
          strikePrice: 145,
          expirationDate: "2026-01-16",
          positionType: "LONG",
        },
      ],
      truncated: false,
    });
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(getPortfolioMock).toHaveBeenCalledWith("at", "ats", "abc123");
    expect(body(res)).toEqual({ configured: true, status: "connected", matches: true, truncated: false });
  });

  it("returns matches: false for a connected call where a leg is missing from E*TRADE's positions", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockResolvedValue({
      positions: [
        {
          symbol: "AAPL",
          quantity: 1,
          pricePaid: 1,
          marketValue: 1,
          securityType: "OPTN",
          callPut: "PUT",
          strikePrice: 145,
          expirationDate: "2026-01-16",
          positionType: "LONG",
        },
      ],
      truncated: false,
    });
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "connected", matches: false, truncated: false });
  });

  it("passes through truncated: true from getPortfolio, so the UI can tell a mismatch apart from an inconclusive check", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockResolvedValue({ positions: [], truncated: true });
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(body(res)).toEqual({ configured: true, status: "connected", matches: false, truncated: true });
  });

  it("maps a 401 EtradeApiError from getPortfolio to {configured, status: 'expired'}, and marks the local link expired", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new EtradeApiErrorMock(401, "unauthorized"));
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(res.status).not.toHaveBeenCalledWith(502);
    expect(body(res)).toEqual({ configured: true, status: "expired" });

    const statusHandler = getHandler("/status", "get");
    const statusRes = fakeRes();
    await statusHandler({} as Request, statusRes, () => {});
    expect(body(statusRes)).toEqual({ configured: true, status: "expired" });
  });

  it("502s with an error field for any other thrown error", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new Error("boom"));
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
    expect(body(res).error).toMatch(/Failed to reconcile/);
  });

  it("502s with an error field for a non-401 EtradeApiError too", async () => {
    db.prepare(
      "INSERT INTO brokerage_links (provider, status, access_token, access_token_secret, account_id_key, updated_at) VALUES ('etrade', 'connected', 'at', 'ats', 'abc123', datetime('now'))"
    ).run();
    getPortfolioMock.mockRejectedValue(new EtradeApiErrorMock(500, "server error"));
    const handler = getHandler("/reconcile-position", "get");
    const res = fakeRes();

    await handler(reqWith(validQuery), res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
  });
});
