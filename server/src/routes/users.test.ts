import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// Settings › Users with Sign-up Closed (ADR-0021, #67), end to end over real HTTP: the auth API,
// the Users API and the Portfolio routes are mounted as index.ts mounts them, on the real
// terminal.db, and each call is told apart by the Web Session the web proxy would forward. Ann
// makes the first User at /setup; she adds Bea with a temporary password, Bea signs in, must
// choose her own, and then she and Ann each see only their own data. Ann promotes, demotes,
// resets, disables and finally deletes Bea, whose data goes with her; the last Admin and the
// first stay.

const API_KEY = "users-test-key";
const ANN_PASSWORD = "ann's own password";
const BEA_TEMPORARY = "bea's temporary password";
const BEA_PASSWORD = "bea's own password";

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let OWNED_TABLES: readonly string[];
let userImagesDir: (typeof import("../imageStore.js"))["userImagesDir"];
let baseUrl: string;
let close: () => void;
const deletedUsers: number[] = [];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-users-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ db, OWNED_TABLES } = await import("../db.js"));
  ({ userImagesDir } = await import("../imageStore.js"));
  const auth = await import("../auth.js");
  const { openUserStore } = await import("../userStore.js");
  const { openPasskeys, relyingPartyFor } = await import("../passkeys.js");
  const { createSignInThrottle } = await import("../signInThrottle.js");
  const { mountAuthRoutes } = await import("./auth.js");
  const { mountUserRoutes } = await import("./users.js");
  const { portfolioRouter } = await import("./portfolio.js");
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { openSettingsStore, setSettingsStore } = await import("../config.js");
  const usersData = await import("../usersData.js");

  const { openWorkspaceStore } = await import("../workspace.js");
  setSettingsStore(openSettingsStore(db));
  openWorkspaceStore(db);
  (await import("../drawings.js")).openDrawingStore(db);
  (await import("../watchlists.js")).openWatchlistStore(db);
  (await import("../priceAlerts/store.js")).openPriceAlertStore(db);
  (await import("../optionsLevels/history.js")).openOptionsLevelsHistoryStore(db);
  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => true, broker: createPaperBroker() });
  const store = openUserStore(db, { scryptCost: 1024 });
  auth.setSessionUserLookup((sessionId) => {
    const session = store.checkSession(sessionId);
    return session ? { id: session.user.id, role: session.user.role, mustChangePassword: session.mustChangePassword } : null;
  });

  const app = express();
  app.use(express.json());
  mountAuthRoutes(app, {
    store,
    throttle: createSignInThrottle(),
    passkeys: openPasskeys(db, { relyingParty: relyingPartyFor("http://localhost:3000") }),
  });
  app.use("/api/portfolios", auth.requireApiKey, portfolioRouter);
  mountUserRoutes(app, {
    store,
    startUsersData: (user) => usersData.startUsersData(db, user.id),
    deleteUsersRows: (userId) => usersData.deleteUsersRows(db, userId),
    afterUserDeleted: (userId) => {
      deletedUsers.push(userId);
      usersData.afterUserDeleted(userId);
    },
  });
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
});

async function call(method: string, path: string, { session, body }: { session?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "X-Api-Key": API_KEY,
      ...(session ? { "X-Session-Id": session } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function signIn(username: string, password: string) {
  const res = await call("POST", "/api/auth/sessions", { body: { username, password } });
  return { status: res.status, session: res.body?.session?.id as string | undefined, error: res.body?.error as string | undefined };
}

const countOf = (table: string, userId: number) =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(userId) as { n: number }).n;

let ann: string;
let bea: string;
let beaId: number;

describe("Settings › Users (#67)", () => {
  it("starts with the first User, an Admin, made at /setup, and Sign-up Closed", async () => {
    const created = await call("POST", "/api/auth", { body: { username: "Ann", password: ANN_PASSWORD } });
    expect(created.status).toBe(201);
    ann = created.body.session.id;
    const list = await call("GET", "/api/users", { session: ann });
    expect(list.status).toBe(200);
    expect(list.body).toEqual({
      users: [{ id: 1, username: "Ann", role: "admin", disabled: false, mustChangePassword: false, createdAt: expect.any(String) }],
      signUpMode: "closed",
      maxUsers: { value: null, editable: true },
    });
  });

  it("lets an Admin add a User with a temporary password, who starts with a Main Portfolio", async () => {
    const added = await call("POST", "/api/users", { session: ann, body: { username: " Bea ", password: BEA_TEMPORARY } });
    expect(added.status).toBe(201);
    expect(added.body.user).toMatchObject({ username: "Bea", role: "user", disabled: false, mustChangePassword: true });
    beaId = added.body.user.id;
    expect(db.prepare("SELECT name FROM portfolios WHERE user_id = ?").all(beaId)).toEqual([{ name: "Main" }]);
  });

  it("refuses a username another User has, compared case-insensitively, and a bad role or password", async () => {
    expect((await call("POST", "/api/users", { session: ann, body: { username: "BEA", password: BEA_TEMPORARY } })).status).toBe(409);
    expect((await call("POST", "/api/users", { session: ann, body: { username: "cy", password: "short" } })).status).toBe(400);
    expect((await call("POST", "/api/users", { session: ann, body: { username: "cy", password: BEA_TEMPORARY, role: "owner" } })).status).toBe(400);
    expect((await call("GET", "/api/users", { session: ann })).body.users).toHaveLength(2);
  });

  it("makes a User signed in with a temporary password choose their own before anything else", async () => {
    const signedIn = await signIn("bea", BEA_TEMPORARY);
    expect(signedIn.status).toBe(201);
    bea = signedIn.session!;
    expect((await call("GET", "/api/auth/sessions/current", { session: bea })).body).toMatchObject({
      username: "Bea",
      role: "user",
      mustChangePassword: true,
    });
    const refused = await call("GET", "/api/portfolios", { session: bea });
    expect(refused).toEqual({ status: 403, body: { error: expect.stringContaining("temporary"), mustChangePassword: true } });

    const changed = await call("POST", "/api/auth/password", {
      session: bea,
      body: { currentPassword: BEA_TEMPORARY, newPassword: BEA_PASSWORD },
    });
    expect(changed.status).toBe(204);
    expect((await call("GET", "/api/auth/sessions/current", { session: bea })).body.mustChangePassword).toBe(false);
    expect((await call("GET", "/api/portfolios", { session: bea })).status).toBe(200);
  });

  it("refuses every User who isn't an Admin", async () => {
    expect((await call("GET", "/api/users", { session: bea })).status).toBe(403);
    expect((await call("POST", "/api/users", { session: bea, body: { username: "cy", password: BEA_TEMPORARY } })).status).toBe(403);
    expect((await call("PATCH", "/api/users/1", { session: bea, body: { role: "user" } })).status).toBe(403);
    expect((await call("POST", "/api/users/1/password", { session: bea, body: { password: BEA_TEMPORARY } })).status).toBe(403);
    expect((await call("DELETE", "/api/users/1?confirm=Ann", { session: bea })).status).toBe(403);
    expect((await call("GET", "/api/users", { session: ann })).body.users[0]).toMatchObject({ role: "admin", disabled: false });
  });
});

describe("two Users, each seeing only their own data (end to end)", () => {
  let annMain: number;
  let beaMain: number;

  it("lists each User only their own Portfolios", async () => {
    const annList = (await call("GET", "/api/portfolios", { session: ann })).body as Array<{ id: number; name: string }>;
    const beaList = (await call("GET", "/api/portfolios", { session: bea })).body as Array<{ id: number; name: string }>;
    expect(annList.map((p) => p.name)).toEqual(["Main"]);
    expect(beaList.map((p) => p.name)).toEqual(["Main"]);
    annMain = annList[0].id;
    beaMain = beaList[0].id;
    expect(annMain).not.toBe(beaMain);
  });

  it("keeps each User's Transactions to themselves", async () => {
    const trade = (symbol: string) => ({ symbol, side: "BUY", quantity: 1, price: 10, executed_at: "2026-12-01T15:00:00Z" });
    expect((await call("POST", `/api/portfolios/${annMain}/transactions`, { session: ann, body: trade("AAPL") })).status).toBe(201);
    expect((await call("POST", `/api/portfolios/${beaMain}/transactions`, { session: bea, body: trade("MSFT") })).status).toBe(201);

    const annsTrades = (await call("GET", `/api/portfolios/${annMain}/transactions`, { session: ann })).body as Array<{ symbol: string }>;
    const beasTrades = (await call("GET", `/api/portfolios/${beaMain}/transactions`, { session: bea })).body as Array<{ symbol: string }>;
    expect(annsTrades.map((t) => t.symbol)).toEqual(["AAPL"]);
    expect(beasTrades.map((t) => t.symbol)).toEqual(["MSFT"]);
    expect((await call("GET", `/api/portfolios/${annMain}/transactions`, { session: bea })).status).toBe(404);
    expect((await call("GET", `/api/portfolios/${beaMain}/transactions`, { session: ann })).status).toBe(404);
  });
});

describe("promoting, demoting and the Admins the server needs", () => {
  it("never demotes, disables or deletes the last Admin, nor lets an Admin disable or delete themselves", async () => {
    const demote = await call("PATCH", "/api/users/1", { session: ann, body: { role: "user" } });
    expect(demote).toEqual({ status: 409, body: { error: expect.stringContaining("last Admin") } });
    expect((await call("PATCH", "/api/users/1", { session: ann, body: { disabled: true } })).status).toBe(409);
    expect((await call("DELETE", "/api/users/1?confirm=Ann", { session: ann })).status).toBe(409);
    expect((await call("GET", "/api/users", { session: ann })).body.users[0]).toMatchObject({ role: "admin", disabled: false });
  });

  it("promotes a User to Admin, who can then manage Users, and lets them step down", async () => {
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { role: "admin" } })).body.user.role).toBe("admin");
    expect((await call("GET", "/api/users", { session: bea })).status).toBe(200);
    // Even with another Admin, the first Admin stays one: the shared market data acts as them.
    expect((await call("PATCH", "/api/users/1", { session: bea, body: { role: "user" } })).body.error).toMatch(/first Admin/);
    expect((await call("DELETE", "/api/users/1?confirm=Ann", { session: bea })).status).toBe(409);
    expect((await call("PATCH", `/api/users/${beaId}`, { session: bea, body: { role: "user" } })).status).toBe(200);
    expect((await call("GET", "/api/users", { session: bea })).status).toBe(403);
  });

  it("answers 404 for a User who doesn't exist, and 400 for a change it can't read", async () => {
    expect((await call("PATCH", "/api/users/999", { session: ann, body: { role: "admin" } })).status).toBe(404);
    expect((await call("PATCH", "/api/users/abc", { session: ann, body: { role: "admin" } })).status).toBe(404);
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: {} })).status).toBe(400);
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { disabled: "yes" } })).status).toBe(400);
    // One change a call: both at once is refused, and nothing changes.
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { role: "admin", disabled: true } })).status).toBe(400);
    expect((await call("GET", "/api/users", { session: ann })).body.users[1]).toMatchObject({ role: "user", disabled: false });
  });
});

describe("resetting a User's password", () => {
  it("gives them a temporary password, ending their sessions; their next sign-in must change it", async () => {
    expect((await call("POST", `/api/users/${beaId}/password`, { session: ann, body: { password: "short" } })).status).toBe(400);
    expect((await call("POST", `/api/users/${beaId}/password`, { session: ann, body: { password: BEA_TEMPORARY } })).status).toBe(204);
    expect((await call("GET", "/api/portfolios", { session: bea })).status).toBe(401);
    expect((await signIn("bea", BEA_PASSWORD)).status).toBe(401);
    const again = await signIn("bea", BEA_TEMPORARY);
    expect(again.status).toBe(201);
    bea = again.session!;
    expect((await call("GET", "/api/portfolios", { session: bea })).status).toBe(403);
    await call("POST", "/api/auth/password", { session: bea, body: { currentPassword: BEA_TEMPORARY, newPassword: BEA_PASSWORD } });
    expect((await call("GET", "/api/portfolios", { session: bea })).status).toBe(200);
  });
});

describe("disabling a User", () => {
  it("ends their sessions and refuses their sign-in until they are enabled again", async () => {
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { disabled: true } })).body.user.disabled).toBe(true);
    expect((await call("GET", "/api/portfolios", { session: bea })).status).toBe(401);
    expect(await signIn("bea", BEA_PASSWORD)).toMatchObject({ status: 403, error: expect.stringContaining("disabled") });
    // A wrong password is still just wrong: being disabled is told only to whoever proves who they are.
    expect((await signIn("bea", "not her password")).status).toBe(401);

    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { disabled: false } })).body.user.disabled).toBe(false);
    const back = await signIn("bea", BEA_PASSWORD);
    expect(back.status).toBe(201);
    bea = back.session!;
  });
});

describe("deleting a User", () => {
  it("needs a confirmation naming them", async () => {
    const res = await call("DELETE", `/api/users/${beaId}`, { session: ann });
    expect(res).toEqual({ status: 400, body: { error: expect.stringContaining("Bea") } });
    expect((await call("DELETE", `/api/users/${beaId}?confirm=Ann`, { session: ann })).status).toBe(400);
    expect((await call("GET", "/api/users", { session: ann })).body.users).toHaveLength(2);
  });

  it("deletes them with all their data, and leaves everyone else's", async () => {
    // Bea's data in every table that has some, besides her Portfolio and Transaction above.
    const { writeAuditLog } = await import("../audit.js");
    const { openDailyValuationStore } = await import("../dailyValuationStore.js");
    const { linkAccount } = await import("../linkedPortfolios.js");
    const { brokerRegistry } = await import("../plugins/brokers.js");
    const { proposePendingOrder } = await import("../pendingOrders.js");
    const beaMain = (db.prepare("SELECT id FROM portfolios WHERE user_id = ?").get(beaId) as { id: number }).id;
    db.prepare("INSERT INTO pending_actions (portfolio_id, operation, payload, user_id) VALUES (?, 'SET_CASH', '{\"cash\":5}', ?)").run(beaMain, beaId);
    db.prepare("INSERT INTO memory_entries (content, user_id) VALUES ('likes MSFT', ?)").run(beaId);
    writeAuditLog({ userId: beaId, eventType: "chat", summary: "Bea's chat", detail: {} });
    writeAuditLog({ userId: 1, eventType: "chat", summary: "Ann's chat", detail: {} });
    const position = { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 1, price: 10, value: 10, stale: false, spread: null } as const;
    openDailyValuationStore(db).save({ portfolioId: beaMain, date: "2026-12-07", value: 10, cash: 0, kind: "live", cashApproximate: false, incomplete: false, positions: [position] });
    const linked = await linkAccount(brokerRegistry, { userId: beaId, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Bea's margin" });
    if (!linked.ok) throw new Error(linked.error);
    const proposed = proposePendingOrder(brokerRegistry, {
      userId: beaId,
      portfolio: linked.portfolio.id,
      order: { legs: [{ instrumentType: "EQUITY", symbol: "MSFT", side: "BUY", quantity: 1 }], type: "limit", timeInForce: "day", limitPrice: 5 },
    });
    if (!proposed.ok) throw new Error(proposed.error);
    db.prepare("INSERT INTO workspace (id, data, version, updated_at, user_id) VALUES (?, '{}', 1, 'now', ?)").run(beaId, beaId);
    db.prepare("INSERT INTO user_settings (user_id, name, value) VALUES (?, 'TRADING_ENABLED', 'false')").run(beaId);
    db.prepare("INSERT INTO drawings (user_id, id, symbol, data, updated_at) VALUES (?, 'd-1', 'MSFT', '{}', 'now')").run(beaId);
    db.prepare("INSERT INTO watchlists (user_id, name, position, symbols, updated_at) VALUES (?, 'Watchlist', 0, '[\"MSFT\"]', 'now')").run(beaId);
    db.prepare(
      "INSERT INTO price_alerts (user_id, id, symbol, status, data, state, created_at, updated_at) VALUES (?, 'a-1', 'MSFT', 'active', '{}', '{}', 'now', 'now')"
    ).run(beaId);
    db.prepare(
      "INSERT INTO price_alert_notices (user_id, alert_id, symbol, message, price, source, delayed, fired_at) VALUES (?, 'a-1', 'MSFT', 'fired', 1, 'nasdaq', 0, 'now')"
    ).run(beaId);
    const { openOptionsLevelsHistoryStore } = await import("../optionsLevels/history.js");
    const snapshot = { symbol: "MSFT", date: "2026-12-07", expiry: "2026-12-11", underlyingPrice: 400, maxPain: 395, impliedMove: 8, callWall: 410, putWall: 390, gammaFlip: 398, source: "nasdaq", delayed: true };
    openOptionsLevelsHistoryStore(db).save({ userId: beaId, ...snapshot }, "now");
    openOptionsLevelsHistoryStore(db).save({ userId: 1, ...snapshot }, "now");
    const { openSavedScreenStore } = await import("../screener/saved.js");
    const screens = openSavedScreenStore(db);
    const input = { name: "Up", screen: { universe: { kind: "sp500" as const }, conditions: [{ condition: "greater-than" as const, price: 1 }] }, runAfterClose: true };
    const beasScreen = screens.create(beaId, input);
    if (beasScreen === "full") throw new Error("full");
    screens.recordAttempt(beaId, beasScreen.id, "2026-12-07", "now");
    screens.create(1, input);
    const { openIndicatorTemplateStore } = await import("../indicatorTemplates.js");
    const templates = openIndicatorTemplateStore(db);
    const content = { indicators: [{ id: "sma-1", indicator: "sma", params: {}, styles: {} }] };
    templates.create(beaId, "Trend", content);
    templates.create(1, "Trend", content);
    mkdirSync(userImagesDir(beaId), { recursive: true });
    writeFileSync(join(userImagesDir(beaId), "image"), "bytes");
    const annRowsBefore = Object.fromEntries(OWNED_TABLES.map((t) => [t, countOf(t, 1)]));
    for (const table of ["portfolios", "transactions", "pending_actions", "portfolio_links", "pending_orders", "daily_valuations", "daily_valuation_positions", "memory_entries", "audit_log"]) {
      expect(countOf(table, beaId), table).toBeGreaterThan(0);
    }

    const res = await call("DELETE", `/api/users/${beaId}?confirm=Bea`, { session: ann });
    expect(res.status).toBe(204);

    for (const table of [...OWNED_TABLES, "workspace", "watchlists", "drawings", "price_alerts", "price_alert_notices", "options_levels_snapshots", "saved_screens", "saved_screen_runs", "indicator_templates", "user_settings"]) {
      expect(countOf(table, beaId), table).toBe(0);
    }
    expect(countOf("indicator_templates", 1)).toBe(1);
    expect(countOf("options_levels_snapshots", 1)).toBe(1);
    expect(countOf("saved_screens", 1)).toBe(1);
    expect(Object.fromEntries(OWNED_TABLES.map((t) => [t, countOf(t, 1)]))).toEqual(annRowsBefore);
    expect(existsSync(userImagesDir(beaId))).toBe(false);
    expect(deletedUsers).toEqual([beaId]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    // The Audit Log is append-only again.
    expect(() => db.prepare("DELETE FROM audit_log WHERE user_id = 1").run()).toThrow(/append-only/);

    expect((await call("GET", "/api/portfolios", { session: bea })).status).toBe(401);
    expect((await signIn("bea", BEA_PASSWORD)).status).toBe(401);
    expect((await call("GET", "/api/users", { session: ann })).body.users.map((u: { username: string }) => u.username)).toEqual(["Ann"]);
    expect((await call("DELETE", `/api/users/${beaId}?confirm=Bea`, { session: ann })).status).toBe(404);
  });
});
