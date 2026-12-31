import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ACCOUNT_TYPES, DEFAULT_ACCOUNT_TYPE } from "./accountTypes.js";
import { moveLlmProviderToFirstAdmin, moveUsersOwnSettings, SETTINGS_TABLE_SQL } from "./config.js";
import { DAILY_VALUATION_TABLES_SQL, DAILY_VALUATION_TRIGGERS_SQL } from "./dailyValuationStore.js";
import { POSITIONS_IMPORTS_TABLE_SQL } from "./positionsImport/store.js";
import { envString } from "./env.js";
import { FIRST_ADMIN_ID, USER_ID_COLUMN_DDL, addUserIdColumn, migrateToUsers, requireUserId } from "./users.js";

// DATA_DIR lets the Docker image point this at the mounted volume: once
// compiled, dist/db.js sits two levels below /app instead of server/src, so
// the source-relative default below would otherwise resolve outside /app.
// An empty DATA_DIR means unset (env.ts), like every other env-only variable.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return envString("DATA_DIR", env) ?? join(root, "data");
}
export const dataDir = resolveDataDir();
mkdirSync(dataDir, { recursive: true });

export const db = new Database(join(dataDir, "terminal.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// Shared by the CREATE TABLE below (fresh DBs) and the migration loop further
// down (pre-existing DBs) so the two column sets can't drift apart.
const OPTION_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: "instrument_type", ddl: "instrument_type TEXT NOT NULL DEFAULT 'EQUITY' CHECK (instrument_type IN ('EQUITY','OPTION'))" },
  { name: "option_type", ddl: "option_type TEXT CHECK (option_type IS NULL OR option_type IN ('CALL','PUT'))" },
  { name: "strike", ddl: "strike REAL CHECK (strike IS NULL OR strike > 0)" },
  { name: "expiration", ddl: "expiration TEXT" },
];

// Same pattern as OPTION_COLUMNS above, for the provenance columns a Pending
// Action's confirm/reject flow needs (see pending_actions below). `source`
// defaults to 'manual' so the existing manual POST /:id/transactions insert
// (which never lists either column) gets 'manual' for free, with no change to
// its column list; only the Pending Action confirm route sets 'ai' + the FK,
// and only a Linked Portfolio's fill import (linkedPortfolioFills.ts) sets 'broker'.
const TRANSACTION_SOURCES = "'manual','ai','broker'";
const PENDING_ACTION_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: "source", ddl: `source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN (${TRANSACTION_SOURCES}))` },
  { name: "pending_action_id", ddl: "pending_action_id INTEGER REFERENCES pending_actions(id)" },
];

// ADR-0004: links the two Legs of a Credit Spread. Nullable and shared by both
// Legs' Transaction rows; NULL for an ordinary single-leg Transaction, which
// aggregates in GET /:id/positions exactly as it does today (that aggregation
// change, and the invariant checks on two rows sharing a spread_id, land via
// server/src/schemas/creditSpread.ts and the POST /:id/credit-spreads route).
const SPREAD_COLUMNS: Array<{ name: string; ddl: string }> = [{ name: "spread_id", ddl: "spread_id TEXT" }];

// A Transaction imported from a Linked Portfolio's Broker (ADR-0011, eodgooch/OpenTerminal#197): the Broker's own
// ids for the fill, which a Portfolio imports once (see the unique index below), and for the
// order it filled, whose Legs share a spread_id. NULL for every other Transaction.
const BROKER_FILL_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: "broker_fill_id", ddl: "broker_fill_id TEXT" },
  { name: "broker_order_id", ddl: "broker_order_id TEXT" },
];

// The User the Transaction belongs to (ADR-0021, #60): added to a table from before it by
// addUserIdColumn, ahead of every rebuild below, which so carries it across.
const USER_ID_COLUMNS: Array<{ name: string; ddl: string }> = [{ name: "user_id", ddl: USER_ID_COLUMN_DDL }];

// A Transaction a Positions Import wrote (ADR-0024, #103): the positions_imports row whose undo
// deletes it. NULL for every other Transaction. Not a foreign key, so adding it to an older table
// needs no rebuild; the import row outlives it (undo only marks the import undone).
const POSITIONS_IMPORT_COLUMNS: Array<{ name: string; ddl: string }> = [{ name: "positions_import_id", ddl: "positions_import_id INTEGER" }];

const TRANSACTION_COLUMNS = [
  ...OPTION_COLUMNS,
  ...PENDING_ACTION_COLUMNS,
  ...SPREAD_COLUMNS,
  ...BROKER_FILL_COLUMNS,
  ...USER_ID_COLUMNS,
  ...POSITIONS_IMPORT_COLUMNS,
];

// Shared by the CREATE TABLE below (fresh DBs) and the rebuild that widens the source CHECK
// on an existing one (further down), so the two can't drift apart.
const transactionsTableSql = (name: string, { ifNotExists = false } = {}) => `
CREATE TABLE ${ifNotExists ? "IF NOT EXISTS " : ""}${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  quantity REAL NOT NULL CHECK (quantity > 0),
  price REAL NOT NULL CHECK (price >= 0),
  executed_at TEXT NOT NULL,
  ${TRANSACTION_COLUMNS.map((c) => c.ddl).join(",\n  ")}
)`;

// Which of a Linked Portfolio's Broker fills have been imported (eodgooch/OpenTerminal#197): every fill executed
// from fills_from up to fills_through (ISO 8601), and NULL for both before the first import.
// The next catch-up asks the Broker from fills_through on, and "import older history" from
// before fills_from. Shared with the ADD COLUMN migration for a link made before eodgooch/OpenTerminal#197.
const PORTFOLIO_LINK_FILL_COLUMNS: Array<{ name: string; ddl: string }> = [
  { name: "fills_from", ddl: "fills_from TEXT" },
  { name: "fills_through", ddl: "fills_through TEXT" },
];

// Shared by audit_log's own CREATE TABLE below and its CHECK-constraint-widening
// migration further down (eodgooch/OpenTerminal#85), so the two copies of this table's shape -- and its two
// append-only triggers -- can't drift apart from one another (a code-review catch on an
// earlier draft of this migration, which duplicated both verbatim).
// The order event types (eodgooch/OpenTerminal#199) record Order Previews, placed orders and their fills, and
// (eodgooch/OpenTerminal#200) replaced and cancelled orders. pending_order (eodgooch/OpenTerminal#202) is a Pending Order's lifecycle, and
// trade_grant (eodgooch/OpenTerminal#203) a Plugin's Trade Grant given or revoked.
const AUDIT_LOG_EVENT_TYPES =
  "'chat','tool_call','pending_action','memory_write','error','fallback','order_preview','order_place','order_fill','order_replace','order_cancel','pending_order','trade_grant'";
/** The newest event type, which the CHECK-widening migration below sniffs for. */
const NEWEST_AUDIT_LOG_EVENT_TYPE = "'trade_grant'";
const AUDIT_LOG_COLUMNS_DDL = `
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  event_type TEXT NOT NULL CHECK (event_type IN (${AUDIT_LOG_EVENT_TYPES})),
  summary TEXT NOT NULL,
  detail TEXT NOT NULL,
  model TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  ${USER_ID_COLUMN_DDL}
`;
const AUDIT_LOG_TRIGGERS_DDL = `
CREATE TRIGGER IF NOT EXISTS audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
CREATE TRIGGER IF NOT EXISTS audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'audit_log is append-only');
END;
`;

// A Portfolio's columns added after it was first made, each added to an older DB by the
// migration further down: its Account Type (ADR-0019, #54), `taxable` unless chosen, so every
// Portfolio from before it is `taxable`. Its CHECK is fixed once the column exists: a type added
// to ACCOUNT_TYPES later needs the table rebuilt, as the transactions source CHECK was below.
// Then a manual Portfolio's Cash Balance (ADR-0019, #55): dollars, negative allowed, 0 until set,
// and when it was last set, NULL until it is. A Linked Portfolio's cash is its Broker's instead.
// Then the broker's account number a Positions Import matches it by (ADR-0024, #103), NULL until
// a positions file's account is matched to it; unique among its User's (an index further down).
const PORTFOLIO_COLUMNS = [
  {
    name: "account_type",
    ddl: `account_type TEXT NOT NULL DEFAULT '${DEFAULT_ACCOUNT_TYPE}' CHECK (account_type IN (${ACCOUNT_TYPES.map((t) => `'${t}'`).join(",")}))`,
  },
  { name: "cash_balance", ddl: "cash_balance REAL NOT NULL DEFAULT 0" },
  { name: "cash_updated_at", ddl: "cash_updated_at TEXT" },
  { name: "broker_account_number", ddl: "broker_account_number TEXT" },
];

// A Pending Action's operations: a Transaction's ADD, EDIT or DELETE (ADR-0002), SET_CASH, a
// proposed Cash Balance (ADR-0019, #55), CLOSE_SPREAD, a proposed Spread Close (ADR-0022), or
// SET_SETTING, a proposed change to one of the User's Settings (ADR-0030, #222), which is no
// Portfolio's: it alone has no portfolio_id, and every other one has one.
// Shared by the CREATE TABLE below and the rebuild that widens the CHECK further down, so the
// two can't drift apart.
const pendingActionsTableSql = (name: string, { ifNotExists = false } = {}) => `
CREATE TABLE ${ifNotExists ? "IF NOT EXISTS " : ""}${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER REFERENCES portfolios(id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK (operation IN ('ADD','EDIT','DELETE','SET_CASH','CLOSE_SPREAD','SET_SETTING')),
  -- 'applied': a Recorded Fill (ADR-0023), written without review and still undoable; 'undone' once it is.
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','applied','undone')),
  -- ON DELETE SET NULL (not the default NO ACTION): confirming a DELETE Pending
  -- Action actually deletes the target transactions row, and this table's own
  -- row must survive that (Pending Actions never auto-expire or get deleted) —
  -- the payload JSON snapshot below is what keeps it self-contained afterwards.
  transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL, -- target tx for EDIT/DELETE; NULL for ADD, SET_CASH and CLOSE_SPREAD
  payload TEXT NOT NULL, -- JSON snapshot of the proposed (or, for DELETE, current) transaction fields, SET_CASH's { cash }, CLOSE_SPREAD's Spread Close, or SET_SETTING's item, Setting, old and new value
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT,
  ${USER_ID_COLUMN_DDL},
  CHECK ((operation = 'SET_SETTING') = (portfolio_id IS NULL))
)`;

// A Portfolio's name is unique among its User's Portfolios (ADR-0021, #61), so two Users can each
// have a "Main". Shared by the CREATE TABLE below and the rebuild that makes a table from before
// Users unique per User further down, so the two can't drift apart.
const PORTFOLIOS_UNIQUE_DDL = "UNIQUE (user_id, name)";
const portfoliosTableSql = (name: string, { ifNotExists = false } = {}) => `
CREATE TABLE ${ifNotExists ? "IF NOT EXISTS " : ""}${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ${PORTFOLIO_COLUMNS.map((c) => c.ddl).join(",\n  ")},
  ${USER_ID_COLUMN_DDL},
  ${PORTFOLIOS_UNIQUE_DDL}
)`;

// Created before the transactions table/migration below because
// pending_action_id (added to transactions by the migration loop further
// down) references this table by FK.
db.exec(`
${portfoliosTableSql("portfolios", { ifNotExists: true })};
${pendingActionsTableSql("pending_actions", { ifNotExists: true })};
${transactionsTableSql("transactions", { ifNotExists: true })};
-- A Spread Close (ADR-0022): closing some or all of a hand-entered Credit Spread at one net debit
-- per share for both Legs, as a Broker fills a spread's closing order, with no per-Leg price.
-- Keyed by the spread's spread_id (no FK: spread_id isn't a key of any table, ADR-0004).
CREATE TABLE IF NOT EXISTS spread_closes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  spread_id TEXT NOT NULL,
  quantity REAL NOT NULL CHECK (quantity > 0),
  price REAL NOT NULL CHECK (price >= 0),
  executed_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ai')),
  pending_action_id INTEGER REFERENCES pending_actions(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ${USER_ID_COLUMN_DDL}
);
CREATE INDEX IF NOT EXISTS spread_closes_portfolio_idx ON spread_closes(portfolio_id, spread_id);
-- A Memory Entry (see CONTEXT.md): a distilled, AI-authored note the assistant
-- saves on its own via the write_memory tool, with no propose/confirm gate.
-- Not portfolio-scoped (memory is per User, ADR-0021, not per-portfolio) and no updated_at/
-- edit path -- the user can only delete a Memory Entry, never edit one in place.
CREATE TABLE IF NOT EXISTS memory_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  content TEXT NOT NULL,
  symbol TEXT,
  category TEXT CHECK (category IS NULL OR category IN ('preference','watchlist','research-note')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  ${USER_ID_COLUMN_DDL}
);
-- An Audit Log Entry (see CONTEXT.md): an append-only record of one unit of AI
-- activity -- a full chat transcript, a Tool Call, a Pending Action lifecycle
-- event, or a Memory Entry write -- plus call metadata and failures. No row
-- here is ever updated or deleted, including by the user (eodgooch/OpenTerminal#23); the two
-- triggers below enforce that at the DB layer, not just by omitting UPDATE/
-- DELETE routes. The one exception: an Admin deleting a User deletes their
-- entries with them (#67, usersData.ts). The detail column is a JSON blob whose shape varies per
-- event_type, documented at each write site (see server/src/audit.ts).
CREATE TABLE IF NOT EXISTS audit_log (${AUDIT_LOG_COLUMNS_DDL});
${AUDIT_LOG_TRIGGERS_DDL}
-- A Congress Trade (issue eodgooch/OpenTerminal#111): one normalized trade line disclosed in a House or
-- Senate Periodic Transaction Report, as produced by providers/houseClerk.ts's
-- houseTrades() or providers/senateefd.ts's fetchRecentSenatePtrTrades()/
-- fetchSenatePtrTradesSince(). transaction_type/transaction_date/amount_range_low/
-- amount_range_high are nullable -- see congressTradesIngest.ts's top comment for why
-- the two scanners' copies of NormalizedCongressTrade disagree on this and which one
-- this table follows. dedup_key is the composite natural key documented in
-- congressTradesIngest.ts (a single filing/PTR discloses multiple trade rows, so
-- source_url alone can't be unique) -- its UNIQUE constraint is what makes
-- re-ingesting an already-stored filing a no-op INSERT OR IGNORE rather than a
-- duplicate row.
CREATE TABLE IF NOT EXISTS congress_trades (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedup_key TEXT NOT NULL UNIQUE,
  chamber TEXT NOT NULL CHECK (chamber IN ('house','senate')),
  member_name TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('self','spouse','dependent-child')),
  ticker TEXT,
  asset_description TEXT NOT NULL,
  transaction_type TEXT CHECK (transaction_type IS NULL OR transaction_type IN ('buy','sell','exchange')),
  transaction_date TEXT,
  disclosure_date TEXT NOT NULL,
  amount_range_low REAL,
  amount_range_high REAL,
  amount_range_label TEXT NOT NULL,
  source_url TEXT NOT NULL,
  parseable INTEGER NOT NULL CHECK (parseable IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS congress_trades_source_url_idx ON congress_trades(source_url);
-- A Linked Portfolio (ADR-0011, eodgooch/OpenTerminal#196): a Portfolio tied to one account at one Broker,
-- registered by the plugin whose id is broker_id. One row per Linked Portfolio; a manual
-- Portfolio has none. An account links to one Portfolio at most. positions/balances are the
-- Broker's last-synced report (JSON, as linkedPortfolios.ts stores it), which the Portfolio
-- shows instead of working Positions out from its Transactions, and keeps showing while the
-- Broker can't be reached. Deleting the Portfolio deletes its link.
CREATE TABLE IF NOT EXISTS portfolio_links (
  portfolio_id INTEGER PRIMARY KEY REFERENCES portfolios(id) ON DELETE CASCADE,
  broker_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account_name TEXT NOT NULL,
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')),
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  positions TEXT,
  balances TEXT,
  synced_at TEXT,
  ${PORTFOLIO_LINK_FILL_COLUMNS.map((c) => c.ddl).join(",\n  ")},
  ${USER_ID_COLUMN_DDL},
  -- A Broker's account ids are unique across its environments (see BrokerAccount.id).
  UNIQUE (broker_id, account_id)
);
-- An order the core previewed for a Linked Portfolio (ADR-0011, eodgooch/OpenTerminal#199), one row per Client
-- Order ID, which the core assigns at the Order Preview. request is the order as previewed
-- (JSON, without its id), which a place must match exactly; cause says who asked for it
-- (JSON, see orders.ts). sent_at is set before the order is first sent to the Broker, and
-- broker_order_id and status once the Broker has answered. Kept for the Audit Log's fill
-- entries and the open-orders list. replaces is the Broker's id of the working order a
-- replacement was previewed for (eodgooch/OpenTerminal#200), NULL for a new order. Deleting the Portfolio deletes
-- its orders.
CREATE TABLE IF NOT EXISTS orders (
  client_order_id TEXT PRIMARY KEY,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  broker_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  environment TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
  request TEXT NOT NULL,
  cause TEXT NOT NULL,
  preview TEXT NOT NULL,
  previewed_at TEXT NOT NULL,
  sent_at TEXT,
  broker_order_id TEXT,
  status TEXT,
  replaces TEXT,
  ${USER_ID_COLUMN_DDL}
);
CREATE INDEX IF NOT EXISTS orders_broker_order_idx ON orders(portfolio_id, broker_order_id);
-- A Pending Order (ADR-0011, eodgooch/OpenTerminal#202): an order the AI assistant proposed for a Linked Portfolio,
-- held for the user to edit, preview, confirm or reject (see pendingOrders.ts). Separate from
-- pending_actions: it never writes the ledger, and once confirmed it goes through the core order
-- path (orders.ts) with the Pending Order as its cause. request is the order as last proposed or
-- edited (JSON, in the core's checked form). client_order_id is the Client Order ID it was sent
-- under, kept while a send the Broker didn't confirm can be retried under it; broker_order_id is
-- the Broker's id once it was placed. Deleting the Portfolio deletes its Pending Orders.
CREATE TABLE IF NOT EXISTS pending_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
  request TEXT NOT NULL,
  rationale TEXT,
  client_order_id TEXT,
  broker_order_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  resolved_at TEXT,
  ${USER_ID_COLUMN_DDL}
);
-- Stored Setting values (ADR-0010): one row per Setting saved from the UI. Env vars
-- of the same name still win; see config.ts. IF NOT EXISTS, so an existing
-- terminal.db gains the table on its next startup.
${SETTINGS_TABLE_SQL}
-- Daily Valuations (ADR-0020, #56): each Portfolio's value on each trading day, with a row per
-- Position, and the end-of-day job's record of the days it ran. See dailyValuationStore.ts.
${DAILY_VALUATION_TABLES_SQL}
-- Positions Imports (ADR-0024, #103): each positions file account applied to a Portfolio. See
-- positionsImport/store.ts.
${POSITIONS_IMPORTS_TABLE_SQL}
`);

// Users (ADR-0021, #60): the Owner Account becomes the first User and an Admin, with its passkeys
// and Web Sessions (users.ts), and every table of a User's personal data gains the `user_id` of
// the User it belongs to, every existing row the first Admin's. Daily Valuation runs, congress
// trades and Settings are the server's, not a User's. The Workspace's table is workspace.ts's,
// which adds its own. Every owned table has it in its DDL above, so a fresh DB has it; an older
// DB's gain it here, before every rebuild below, each of which carries it across. A rebuild added
// later must carry user_id across too. Deleting a User deletes their rows from each (usersData.ts).
export const OWNED_TABLES = [
  "portfolios",
  "transactions",
  "spread_closes",
  "pending_actions",
  "portfolio_links",
  "orders",
  "pending_orders",
  "daily_valuations",
  "daily_valuation_positions",
  "daily_valuation_ledger_changes",
  "positions_imports",
  "memory_entries",
  "audit_log",
];
migrateToUsers(db);
for (const table of OWNED_TABLES) addUserIdColumn(db, table);

// Migration for a pre-eodgooch/OpenTerminal#85 audit_log table: its event_type CHECK constraint predates the
// "fallback" event type (see audit.ts), and SQLite has no ALTER TABLE for widening a CHECK
// in place (unlike the ADD COLUMN migration below, which SQLite does support directly) --
// the standard SQLite workaround is to rename the old table aside, create a fresh one with
// the updated CHECK, copy every row across unchanged, then drop the old one. Detected by
// sniffing the table's own stored CREATE TABLE SQL for the new value, so this is a no-op
// (never runs this block) on a DB that was just created fresh by the CREATE TABLE IF NOT
// EXISTS above, or one that already went through this migration before.
const auditLogSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'audit_log'").get() as
    | { sql: string }
    | undefined
)?.sql;
// The same rebuild widens it again for the order event types (eodgooch/OpenTerminal#199), so it sniffs for the
// newest type: a table from before any of them is rebuilt once with them all.
if (auditLogSql && !auditLogSql.includes(NEWEST_AUDIT_LOG_EVENT_TYPE)) {
  // Wrapped in one transaction (a code-review catch on an earlier draft, which ran this as
  // several unguarded statements) so a crash partway through can never strand rows in
  // audit_log_pre_fallback_migration while a fresh, empty audit_log (which would already
  // satisfy the sniff check above and so never retry the migration) exists alongside it --
  // on any failure, SQLite rolls the whole rename/create/copy/drop back to the original
  // table untouched, so the next startup's sniff check above correctly retries it.
  db.transaction(() => {
    db.exec(`
      ALTER TABLE audit_log RENAME TO audit_log_pre_fallback_migration;
      CREATE TABLE audit_log (${AUDIT_LOG_COLUMNS_DDL});
      INSERT INTO audit_log (id, created_at, event_type, summary, detail, model, input_tokens, output_tokens, user_id)
        SELECT id, created_at, event_type, summary, detail, model, input_tokens, output_tokens, user_id
        FROM audit_log_pre_fallback_migration;
      DROP TABLE audit_log_pre_fallback_migration;
      ${AUDIT_LOG_TRIGGERS_DDL}
    `);
  })();
}

// Migration for pre-existing DBs created before the option-position / Pending
// Action provenance columns above existed: this file is the only migration
// mechanism in this repo (no framework), so it runs unconditionally at module
// load, right alongside the CREATE TABLE and defaultPortfolio seed logic below.
const existingColumns = new Set(
  (db.prepare("PRAGMA table_info(transactions)").all() as Array<{ name: string }>).map((c) => c.name)
);
for (const col of TRANSACTION_COLUMNS) {
  if (!existingColumns.has(col.name)) {
    db.exec(`ALTER TABLE transactions ADD COLUMN ${col.ddl}`);
  }
}

// Migration for a transactions table whose source CHECK predates 'broker' (eodgooch/OpenTerminal#197). SQLite can't
// widen a CHECK in place, so the table is rebuilt the way SQLite documents for a table other
// tables point at (pending_actions.transaction_id): foreign keys off, a new table under a
// temporary name, every row copied with its id, the old table dropped and the new one renamed,
// all in one transaction, then the foreign keys checked and switched back on. A no-op on a fresh
// DB, whose CREATE TABLE above already has the new CHECK.
const transactionsSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'transactions'").get() as { sql: string }
).sql;
if (!transactionsSql.includes("'broker'")) {
  const columns = ["id", "portfolio_id", "symbol", "side", "quantity", "price", "executed_at", ...TRANSACTION_COLUMNS.map((c) => c.name)].join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        ${transactionsTableSql("transactions_with_broker_source")};
        INSERT INTO transactions_with_broker_source (${columns}) SELECT ${columns} FROM transactions;
        DROP TABLE transactions;
        ALTER TABLE transactions_with_broker_source RENAME TO transactions;
      `);
      const broken = db.pragma("foreign_key_check") as unknown[];
      if (broken.length > 0) throw new Error(`transactions migration broke ${broken.length} foreign key(s)`);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// A Broker fill is imported into a Linked Portfolio once, however often it is fetched (eodgooch/OpenTerminal#197).
db.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS transactions_broker_fill_idx ON transactions(portfolio_id, broker_fill_id) WHERE broker_fill_id IS NOT NULL"
);

const existingLinkColumns = new Set(
  (db.prepare("PRAGMA table_info(portfolio_links)").all() as Array<{ name: string }>).map((c) => c.name)
);
for (const col of PORTFOLIO_LINK_FILL_COLUMNS) {
  if (!existingLinkColumns.has(col.name)) db.exec(`ALTER TABLE portfolio_links ADD COLUMN ${col.ddl}`);
}

// A portfolios table from before #54 gains account_type, `taxable` for every existing row, and one
// from before #55 its Cash Balance, 0 and never set.
const portfolioColumns = new Set((db.prepare("PRAGMA table_info(portfolios)").all() as Array<{ name: string }>).map((c) => c.name));
for (const col of PORTFOLIO_COLUMNS) {
  if (!portfolioColumns.has(col.name)) db.exec(`ALTER TABLE portfolios ADD COLUMN ${col.ddl}`);
}

// Migration for a pending_actions table whose operation CHECK predates SET_CASH (#55),
// CLOSE_SPREAD (ADR-0022) or SET_SETTING (#222, whose portfolio_id is NULL), or whose status CHECK predates a Recorded Fill's 'applied'/'undone' (ADR-0023), rebuilt the way the transactions table is above, since
// transactions.pending_action_id and spread_closes.pending_action_id point at it. A no-op on a
// fresh DB, whose CREATE TABLE already has both.
const pendingActionsSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'pending_actions'").get() as { sql: string }
).sql;
if (!pendingActionsSql.includes("'SET_SETTING'") || !pendingActionsSql.includes("'undone'")) {
  const columns = "id, portfolio_id, operation, status, transaction_id, payload, created_at, resolved_at, user_id";
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        ${pendingActionsTableSql("pending_actions_widened")};
        INSERT INTO pending_actions_widened (${columns}) SELECT ${columns} FROM pending_actions;
        DROP TABLE pending_actions;
        ALTER TABLE pending_actions_widened RENAME TO pending_actions;
      `);
      const broken = db.pragma("foreign_key_check") as unknown[];
      if (broken.length > 0) throw new Error(`pending_actions migration broke ${broken.length} foreign key(s)`);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// An orders table from eodgooch/OpenTerminal#199 gains replaces (eodgooch/OpenTerminal#200).
const orderColumns = new Set((db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>).map((c) => c.name));
if (!orderColumns.has("replaces")) db.exec("ALTER TABLE orders ADD COLUMN replaces TEXT");

// The Markers, the Trading Switch and the Trade Grants were the Owner Account's, kept in the
// shared `settings` table; each User now has their own in `user_settings` (#63), and the ones
// there were are copied, once, to the first Admin.
moveUsersOwnSettings(db);
// So was the LLM Provider, its Settings and Provider Sign-ins; each User now has their own (#69),
// and the ones there were are copied, once, to the first Admin.
moveLlmProviderToFirstAdmin(db);

// A portfolios table from before #61 has names unique across every User: it is rebuilt with them
// unique per User, the way the transactions table is above, since every table under a Portfolio
// points at it. A no-op on a fresh DB, whose CREATE TABLE already has it.
const portfoliosSql = (
  db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'portfolios'").get() as { sql: string }
).sql;
if (!portfoliosSql.includes(PORTFOLIOS_UNIQUE_DDL)) {
  const columns = ["id", "name", "created_at", ...PORTFOLIO_COLUMNS.map((c) => c.name), "user_id"].join(", ");
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        ${portfoliosTableSql("portfolios_unique_per_user")};
        INSERT INTO portfolios_unique_per_user (${columns}) SELECT ${columns} FROM portfolios;
        DROP TABLE portfolios;
        ALTER TABLE portfolios_unique_per_user RENAME TO portfolios;
      `);
      const broken = db.pragma("foreign_key_check") as unknown[];
      if (broken.length > 0) throw new Error(`portfolios migration broke ${broken.length} foreign key(s)`);
    })();
  } finally {
    db.pragma("foreign_keys = ON");
  }
}

// Every owned table's user_id is required, with no default (#66): a table from before that, whose
// user_id was added with the first Admin's id as its default (above, or by a release from #60 on),
// is rebuilt without it. Last, so each rebuild above has already run on it.
for (const table of OWNED_TABLES) requireUserId(db, table);

// Ledger changes queue the Daily Valuations they reach (dailyValuationStore.ts). Made after every
// rebuild of transactions above, which would drop them. The first time, every Portfolio with
// Daily Valuations is queued from its first one, so a day stored before a back-dated change the
// triggers weren't there to see is settled too.
const valuationTriggersMade =
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'transactions_queue_insert_for_valuations'").get() !== undefined;
db.transaction(() => {
  db.exec(DAILY_VALUATION_TRIGGERS_SQL);
  if (!valuationTriggersMade) {
    db.exec(`INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id)
             SELECT portfolio_id, MIN(date), user_id FROM daily_valuations GROUP BY portfolio_id, user_id`);
  }
})();

// A broker's account number matches one of a User's Portfolios at most (ADR-0024, #103). Made after
// every rebuild of portfolios above, which would drop it.
db.exec(
  "CREATE UNIQUE INDEX IF NOT EXISTS portfolios_broker_account_idx ON portfolios(user_id, broker_account_number) WHERE broker_account_number IS NOT NULL"
);

// A fresh database starts with one Portfolio, the first Admin's: the first User /setup makes.
const defaultPortfolio = db.prepare("SELECT id FROM portfolios LIMIT 1").get();
if (!defaultPortfolio) {
  db.prepare("INSERT INTO portfolios (name, user_id) VALUES (?, ?)").run("Main", FIRST_ADMIN_ID);
}
