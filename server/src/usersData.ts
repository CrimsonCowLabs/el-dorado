// What a User starts with, and what goes when an Admin deletes one (ADR-0021, #67).
//
// A User added from Settings › Users starts with one Portfolio, "Main", as the first User does on
// a fresh install (db.ts), so the Accounts page and the AI have somewhere to record a trade.
//
// Deleting a User deletes every row of their personal data, in every table that has a `user_id`
// (db.ts's OWNED_TABLES, the Workspace, their Watchlists, their Drawings, their Price Alerts and notices, their Options Levels snapshots, their saved screens and their results, their Indicator templates) and their own Settings in `user_settings` (Markers, Trade
// Grants, the Trading Switch, per-user Plugin Settings such as Broker credentials), in the
// transaction that deletes the User (UserStore.remove). Their Stored Images, files on disk, go
// once that has committed, and every Plugin is told (onUserRemoved, Plugin API 2.7.0) so it can
// close what it kept for them, such as a Broker session and its timers.
import { rmSync } from "node:fs";
import type Database from "better-sqlite3";
import { OWNED_TABLES } from "./db.js";
import { userImagesDir } from "./imageStore.js";
import { INDICATOR_TEMPLATES_TABLE } from "./indicatorTemplates.js";
import { forgetLlmOnLoadChecks } from "./llm/onLoadCheck.js";
import { OPTIONS_LEVELS_SNAPSHOTS_TABLE } from "./optionsLevels/history.js";
import { notifyPluginsUserRemoved } from "./plugins/loader.js";
import { PRICE_ALERT_TABLES } from "./priceAlerts/store.js";
import { SAVED_SCREEN_TABLES } from "./screener/saved.js";

/** The name of the Portfolio a new User starts with. */
export const FIRST_PORTFOLIO_NAME = "Main";

/** Gives a new User what every User starts with: their "Main" Portfolio. Runs in UserStore.add's transaction. */
export function startUsersData(db: Database.Database, userId: number): void {
  db.prepare("INSERT INTO portfolios (name, user_id) VALUES (?, ?)").run(FIRST_PORTFOLIO_NAME, userId);
}

const tableExists = (db: Database.Database, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

/**
 * Deletes every row of the User's data in terminal.db. Runs in UserStore.remove's transaction:
 * foreign keys are checked when it commits, so the tables can go in any order, as each one's rows
 * under the User's Portfolios are the User's too.
 */
export function deleteUsersRows(db: Database.Database, userId: number): void {
  db.pragma("defer_foreign_keys = ON");
  for (const table of [...OWNED_TABLES, "workspace", "watchlists", "drawings", ...PRICE_ALERT_TABLES, OPTIONS_LEVELS_SNAPSHOTS_TABLE, ...SAVED_SCREEN_TABLES, INDICATOR_TEMPLATES_TABLE, "user_settings"]) {
    if (!tableExists(db, table)) continue;
    if (table === "audit_log") deleteAuditLog(db, userId);
    else db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
  }
}

/**
 * The Audit Log is append-only (db.ts): a trigger refuses every DELETE, so nothing can tamper
 * with a User's record of their AI's activity. A deleted User's goes with them all the same, so
 * the trigger is dropped for this one DELETE and made again from its own SQL, all inside the
 * caller's transaction: if anything fails, it is back as it was.
 */
function deleteAuditLog(db: Database.Database, userId: number): void {
  const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(AUDIT_LOG_NO_DELETE) as
    | { sql: string }
    | undefined;
  if (trigger) db.exec(`DROP TRIGGER ${AUDIT_LOG_NO_DELETE}`);
  db.prepare("DELETE FROM audit_log WHERE user_id = ?").run(userId);
  if (trigger) db.exec(trigger.sql);
}

const AUDIT_LOG_NO_DELETE = "audit_log_no_delete";

/** Once the User's rows are gone: deletes their Stored Images and tells every Plugin. The User is
 * already deleted, so a failure here is logged rather than thrown, and the Plugins are told anyway. */
export function afterUserDeleted(userId: number, log: (line: string) => void = console.error): void {
  try {
    rmSync(userImagesDir(userId), { recursive: true, force: true });
  } catch (err) {
    log(`[users] Couldn't delete the Stored Images of deleted User ${userId}: ${err instanceof Error ? err.message : String(err)}`);
  }
  forgetLlmOnLoadChecks(userId);
  notifyPluginsUserRemoved(userId, log);
}
