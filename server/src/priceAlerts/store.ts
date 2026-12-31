// Where Price Alerts (#165) are kept: each User's alerts and the notices of the ones that fired,
// in terminal.db beside their Drawings, so they survive a restart and no other User sees them
// (ADR-0021: every row has its User's id).
//
// An alert's checker state (the last price seen, the bar it last fired in) is kept beside it.
// A User's edit bumps the alert's revision and forgets that state; the job's check is recorded
// only against the revision it checked, so a check that was running while the User edited (or
// paused, or deleted) the alert never undoes the edit or fires the old condition.
//
// An alert on a line Drawing (#166) names the Drawing, never a copy of its points. When the
// Drawing is deleted its alerts go with it, or are kept as alerts on the price where the line is
// then (drawingDeleted), so none is left on a Drawing no one can see; and a Drawing with alerts
// isn't moved to another symbol (#181) or made anything but a line (#182) (onDrawing,
// routes/drawings.ts).
//
// An alert past its expiry (#198) is answered `expired` and left out of the active ones, decided
// at each read by the store's clock: what is stored is the status the User set.
//
// What an alert watches is kept as a condition list (#199, conditions.ts), and its checker state
// as each condition's own memory beside the alert's last fired bar. An alert kept before then,
// with one condition's fields on the alert itself, is moved to a list of that one condition, and
// its state to that condition's, when the store is opened (upgradeConditionLists), once.
//
// A Watchlist alert (#201) is kept with no symbol (its `symbol` column empty, so no symbol's list
// holds it) and its Watchlist's id in its data; its state holds each symbol's memory. A round's
// check of it is recorded at once (recordWatchlistRound): its state and a notice for each symbol
// that fired, named by that symbol. It is never triggered as a whole. Deleting its Watchlist
// deletes it (watchlistDeleted, routes/watchlists.ts), rather than leave an alert on a list no
// one can see.
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { USER_ID_COLUMN_DDL } from "../users.js";
import type { Drawing } from "../drawings.js";
import {
  alertInputOf,
  alertShownStatus,
  isAlertExpired,
  NO_ALERT_STATE,
  type AlertFire,
  type AlertShownStatus,
  type AlertState,
  type ConditionState,
  type PriceAlertInput,
} from "./alerts.js";
import { conditionOfFields, type Condition } from "./conditions.js";
import { lineAlertPrice } from "./lines.js";

/** The most alerts a User keeps, active or not. */
export const ALERTS_PER_USER = 500;
/** The most notices a User's list holds; older ones go as new ones come. */
export const NOTICES_KEPT = 200;

export interface PriceAlert extends Omit<PriceAlertInput, "status"> {
  /** Its status, or `expired` past its expiry (#198). */
  status: AlertShownStatus;
  id: string;
  createdAt: string;
  updatedAt: string;
  /** When a `once` alert fired and was done, else null. */
  triggeredAt: string | null;
  /** When it last fired, once or once per bar, else null. */
  lastFiredAt: string | null;
}

/** A fired alert, as the app shows it and the channels were sent it. */
export interface AlertNotice {
  id: number;
  alertId: string;
  symbol: string;
  message: string;
  price: number;
  source: string;
  delayed: boolean;
  firedAt: string;
  seen: boolean;
  /** How each delivery channel the User has set up took it, and the alert's webhook (#197,
   * `webhook`); empty until delivery is done. */
  deliveries: Record<string, { ok: boolean; error?: string }>;
}

/** An active alert, with its User and what the checker needs. */
export interface CheckedAlert {
  userId: number;
  alert: PriceAlert;
  state: AlertState;
  revision: number;
}

export interface PriceAlertStore {
  /** The User's alerts, oldest first, on one symbol or all. */
  list(userId: number, symbol?: string): PriceAlert[];
  get(userId: number, id: string): PriceAlert | null;
  /** Makes an alert; null when the User already has ALERTS_PER_USER. */
  create(userId: number, input: PriceAlertInput): PriceAlert | null;
  /** Replaces one of the User's alerts, forgetting what its checks saw; null when they have none by that id. */
  update(userId: number, id: string, input: PriceAlertInput): PriceAlert | null;
  remove(userId: number, id: string): boolean;
  /** The User's alerts on one of their Drawings, oldest first. */
  onDrawing(userId: number, drawingId: string): PriceAlert[];
  /** The Drawing has been deleted: its alerts go too, or with `keep` become alerts on the price
   * where the line is at `at` (epoch ms), starting their watch afresh. Answers how many of each. */
  drawingDeleted(userId: number, drawing: Pick<Drawing, "id" | "tool" | "points"> & Partial<Pick<Drawing, "symbol">>, keep: boolean, at: number): { deleted: number; kept: number };
  /** The Watchlist has been deleted (#201): the User's alerts on it go too. Answers how many. */
  watchlistDeleted(userId: number, watchlistId: number): number;
  /** Every User's active alerts, but those past their expiry (#198). */
  active(): CheckedAlert[];
  /** Keeps what a check of `revision` saw. Nothing changes when the alert has since been edited
   * or deleted, or isn't active. */
  recordWatch(checked: CheckedAlert, state: AlertState): void;
  /** Records a fire of `revision`: keeps its state, makes a `once` alert triggered and adds a
   * notice. Null, with nothing changed, when the alert has since been edited, deleted or paused. */
  recordFire(checked: CheckedAlert, state: AlertState, fire: AlertFire, message: string): AlertNotice | null;
  /** Records a round's check of a Watchlist alert (#201) of `revision`: keeps its state and adds a
   * notice for each symbol that fired, named by it, in order; the alert stays active. None, with
   * nothing changed, when the alert has since been edited, deleted or paused. */
  recordWatchlistRound(checked: CheckedAlert, state: AlertState, fires: ReadonlyArray<{ symbol: string; fire: AlertFire; message: string }>): AlertNotice[];
  /** Adds a notice no alert's fire made, such as a saved screen's new matches (#203), to the
   * User's list beside their alerts' (`alertId` naming what made it, `screen:<id>`); it names no
   * one symbol or price. */
  recordNotice(userId: number, alertId: string, message: string, at: number): AlertNotice;
  /** Keeps how the channels named took a notice, beside how any others did: the webhook's
   * (#197) is recorded when its tries are done, apart from the User's channels. */
  recordDeliveries(userId: number, noticeId: number, deliveries: AlertNotice["deliveries"]): void;
  /** The User's latest notices, newest first, and how many they haven't seen. */
  notices(userId: number, limit?: number): { notices: AlertNotice[]; unseen: number };
  /** Marks the User's notices seen, up to and including `upTo`, or all of them. */
  markSeen(userId: number, upTo?: number): void;
}

const PRICE_ALERTS_SQL = `
CREATE TABLE IF NOT EXISTS price_alerts (
  ${USER_ID_COLUMN_DDL},
  id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  status TEXT NOT NULL,
  data TEXT NOT NULL,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  triggered_at TEXT,
  last_fired_at TEXT,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS price_alerts_active ON price_alerts (status);
CREATE TABLE IF NOT EXISTS price_alert_notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ${USER_ID_COLUMN_DDL},
  alert_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  message TEXT NOT NULL,
  price REAL NOT NULL,
  source TEXT NOT NULL,
  delayed INTEGER NOT NULL,
  fired_at TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0,
  deliveries TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS price_alert_notices_by_user ON price_alert_notices (user_id, id);
`;

/** The tables a deleted User's rows go from (usersData.ts). */
export const PRICE_ALERT_TABLES = ["price_alerts", "price_alert_notices"] as const;

type AlertRow = {
  user_id: number;
  id: string;
  data: string;
  state: string;
  revision: number;
  status: string;
  created_at: string;
  updated_at: string;
  triggered_at: string | null;
  last_fired_at: string | null;
};

type NoticeRow = {
  id: number;
  alert_id: string;
  symbol: string;
  message: string;
  price: number;
  source: string;
  delayed: number;
  fired_at: string;
  seen: number;
  deliveries: string;
};

/**
 * An alert's `data` and `state` as kept before #199, moved to a condition list: its one
 * condition's fields (`condition`, `price`, `target`) become a list of that one condition, and
 * the state's crossing memory (`lastPrice`, `lastLevel`, `lineKey`) that condition's. Kept as
 * they are when already moved. Pure, so a test can read what is done to a row.
 */
export function conditionListOfRow(data: Record<string, unknown>, state: Record<string, unknown>): { data: Record<string, unknown>; state: Record<string, unknown> } {
  let movedData = data;
  if (!Array.isArray(data.conditions)) {
    const { condition, price, target, ...alert } = data;
    const conditions: Condition[] =
      condition === undefined ? [] : [conditionOfFields({ condition, price, target } as Condition)];
    movedData = { ...alert, conditions };
  }
  let movedState = state;
  if (!Array.isArray(state.conditions)) {
    const { lastPrice, lastLevel, lineKey, lastFiredBar } = state;
    const memory: ConditionState = {
      lastPrice: typeof lastPrice === "number" ? lastPrice : null,
      ...(lastLevel !== undefined && { lastLevel: lastLevel as number | null }),
      ...(lineKey !== undefined && { lineKey: lineKey as string | null }),
    };
    // A state with nothing remembered has no condition's memory to move.
    const conditions = lastPrice === undefined || lastPrice === null ? [] : [memory];
    movedState = { lastFiredBar: typeof lastFiredBar === "string" ? lastFiredBar : null, conditions };
  }
  return { data: movedData, state: movedState };
}

/** Moves every alert kept before #199 to a condition list (conditionListOfRow), in one
 * transaction. A row already moved is left alone, so this is done once however often it runs. */
function upgradeConditionLists(db: Database.Database): void {
  const unmoved = db.prepare(
    "SELECT user_id, id, data, state FROM price_alerts WHERE json_type(data, '$.conditions') IS NOT 'array' OR json_type(state, '$.conditions') IS NOT 'array'"
  );
  const set = db.prepare("UPDATE price_alerts SET data = ?, state = ? WHERE user_id = ? AND id = ?");
  db.transaction(() => {
    for (const row of unmoved.all() as Array<{ user_id: number; id: string; data: string; state: string }>) {
      const moved = conditionListOfRow(JSON.parse(row.data) as Record<string, unknown>, JSON.parse(row.state) as Record<string, unknown>);
      set.run(JSON.stringify(moved.data), JSON.stringify(moved.state), row.user_id, row.id);
    }
  })();
}

/** An alert's input as stored, with the status the User set. */
function storedOf(row: AlertRow): PriceAlertInput {
  return { ...(JSON.parse(row.data) as PriceAlertInput), status: row.status as PriceAlertInput["status"] };
}

/** An alert as it shows at `now`: past its expiry, `expired`. */
function alertOf(row: AlertRow, now: number): PriceAlert {
  const input = storedOf(row);
  return {
    id: row.id,
    ...input,
    status: alertShownStatus(input, now),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    triggeredAt: row.triggered_at,
    lastFiredAt: row.last_fired_at,
  };
}

function noticeOf(row: NoticeRow): AlertNotice {
  return {
    id: row.id,
    alertId: row.alert_id,
    symbol: row.symbol,
    message: row.message,
    price: row.price,
    source: row.source,
    delayed: row.delayed === 1,
    firedAt: row.fired_at,
    seen: row.seen === 1,
    deliveries: JSON.parse(row.deliveries) as AlertNotice["deliveries"],
  };
}

/** Opens the Price Alerts kept in `db`, making their tables on first use. */
export function openPriceAlertStore(db: Database.Database, now: () => number = Date.now): PriceAlertStore {
  db.exec(PRICE_ALERTS_SQL);
  upgradeConditionLists(db);
  const iso = () => new Date(now()).toISOString();
  const COLUMNS = "user_id, id, data, state, revision, status, created_at, updated_at, triggered_at, last_fired_at";
  const listAll = db.prepare(`SELECT ${COLUMNS} FROM price_alerts WHERE user_id = ? ORDER BY rowid`);
  const listSymbol = db.prepare(`SELECT ${COLUMNS} FROM price_alerts WHERE user_id = ? AND symbol = ? ORDER BY rowid`);
  const getOne = db.prepare(`SELECT ${COLUMNS} FROM price_alerts WHERE user_id = ? AND id = ?`);
  const count = db.prepare("SELECT COUNT(*) AS n FROM price_alerts WHERE user_id = ?");
  const insert = db.prepare(
    `INSERT INTO price_alerts (user_id, id, symbol, status, data, state, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
  );
  const replace = db.prepare(
    `UPDATE price_alerts SET symbol = ?, status = ?, data = ?, state = ?, revision = revision + 1, updated_at = ?,
       triggered_at = CASE WHEN ? = 'triggered' THEN triggered_at ELSE NULL END
     WHERE user_id = ? AND id = ?`
  );
  const del = db.prepare("DELETE FROM price_alerts WHERE user_id = ? AND id = ?");
  const delWatchlist = db.prepare("DELETE FROM price_alerts WHERE user_id = ? AND json_extract(data, '$.watchlistId') = ?");
  const listDrawing = db.prepare(
    `SELECT ${COLUMNS} FROM price_alerts WHERE user_id = ?
       AND EXISTS (SELECT 1 FROM json_each(data, '$.conditions') WHERE json_extract(value, '$.target.drawingId') = ?) ORDER BY rowid`
  );
  const activeAll = db.prepare(`SELECT ${COLUMNS} FROM price_alerts WHERE status = 'active' ORDER BY user_id, rowid`);
  const watch = db.prepare(
    "UPDATE price_alerts SET state = ? WHERE user_id = ? AND id = ? AND revision = ? AND status = 'active'"
  );
  const roundFired = db.prepare(
    "UPDATE price_alerts SET state = ?, last_fired_at = ? WHERE user_id = ? AND id = ? AND revision = ? AND status = 'active'"
  );
  const fireStmt = db.prepare(
    `UPDATE price_alerts SET state = ?, status = ?, last_fired_at = ?, triggered_at = CASE WHEN ? = 'triggered' THEN ? ELSE triggered_at END
     WHERE user_id = ? AND id = ? AND revision = ? AND status = 'active'`
  );
  const insertNotice = db.prepare(
    `INSERT INTO price_alert_notices (user_id, alert_id, symbol, message, price, source, delayed, fired_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const NOTICE_COLUMNS = "id, alert_id, symbol, message, price, source, delayed, fired_at, seen, deliveries";
  const getNotice = db.prepare(`SELECT ${NOTICE_COLUMNS} FROM price_alert_notices WHERE user_id = ? AND id = ?`);
  const trimNotices = db.prepare(
    `DELETE FROM price_alert_notices WHERE user_id = ? AND id NOT IN
       (SELECT id FROM price_alert_notices WHERE user_id = ? ORDER BY id DESC LIMIT ${NOTICES_KEPT})`
  );
  const setDeliveries = db.prepare("UPDATE price_alert_notices SET deliveries = json_patch(deliveries, ?) WHERE user_id = ? AND id = ?");
  const latestNotices = db.prepare(`SELECT ${NOTICE_COLUMNS} FROM price_alert_notices WHERE user_id = ? ORDER BY id DESC LIMIT ?`);
  const unseenCount = db.prepare("SELECT COUNT(*) AS n FROM price_alert_notices WHERE user_id = ? AND seen = 0");
  const seenUpTo = db.prepare("UPDATE price_alert_notices SET seen = 1 WHERE user_id = ? AND id <= ? AND seen = 0");
  const seenAll = db.prepare("UPDATE price_alert_notices SET seen = 1 WHERE user_id = ? AND seen = 0");

  const shown = (row: AlertRow) => alertOf(row, now());
  const addNotice = (userId: number, alertId: string, symbol: string, fire: AlertFire, message: string): AlertNotice => {
    const when = new Date(fire.at).toISOString();
    const id = Number(insertNotice.run(userId, alertId, symbol, message, fire.price, fire.source, fire.delayed ? 1 : 0, when).lastInsertRowid);
    return noticeOf(getNotice.get(userId, id) as NoticeRow);
  };
  const get = (userId: number, id: string) => {
    const row = getOne.get(userId, id) as AlertRow | undefined;
    return row ? shown(row) : null;
  };
  const dataOf = (input: PriceAlertInput) => {
    const { status: _status, ...rest } = alertInputOf(input);
    return JSON.stringify(rest);
  };

  const update = (userId: number, id: string, input: PriceAlertInput) => {
    const kept = alertInputOf(input);
    const changed = replace.run(kept.symbol ?? "", kept.status, dataOf(kept), JSON.stringify(NO_ALERT_STATE), iso(), kept.status, userId, id).changes;
    return changed > 0 ? get(userId, id) : null;
  };
  const rowsOnDrawing = (userId: number, drawingId: string) => listDrawing.all(userId, drawingId) as AlertRow[];
  const onDrawing = (userId: number, drawingId: string) => rowsOnDrawing(userId, drawingId).map(shown);

  return {
    list(userId, symbol) {
      const rows = (symbol === undefined ? listAll.all(userId) : listSymbol.all(userId, symbol)) as AlertRow[];
      return rows.map(shown);
    },
    get,
    create: db.transaction((userId: number, input: PriceAlertInput) => {
      if ((count.get(userId) as { n: number }).n >= ALERTS_PER_USER) return null;
      const id = randomUUID();
      const kept = alertInputOf(input);
      const when = iso();
      insert.run(userId, id, kept.symbol ?? "", kept.status, dataOf(kept), JSON.stringify(NO_ALERT_STATE), when, when);
      return get(userId, id);
    }),
    update,
    remove(userId, id) {
      return del.run(userId, id).changes > 0;
    },
    onDrawing,
    drawingDeleted: db.transaction((userId: number, drawing: Pick<Drawing, "id" | "tool" | "points"> & Partial<Pick<Drawing, "symbol">>, keep: boolean, at: number) => {
      const price = keep ? lineAlertPrice(drawing, at) : null;
      let deleted = 0;
      let kept = 0;
      for (const row of rowsOnDrawing(userId, drawing.id)) {
        if (!keep) {
          del.run(userId, row.id);
          deleted++;
          continue;
        }
        // As stored, so an expired one (#198) keeps the status its User set.
        const stored = storedOf(row);
        const conditions = stored.conditions.map((condition) =>
          condition.target?.kind === "drawing" && condition.target.drawingId === drawing.id
            ? // Where the line is now, or (a line with no price above 0) the price it was saved at.
              { condition: condition.condition, price: price ?? condition.price }
            : condition
        );
        update(userId, row.id, { ...stored, conditions });
        kept++;
      }
      return { deleted, kept };
    }),
    watchlistDeleted(userId, watchlistId) {
      return delWatchlist.run(userId, watchlistId).changes;
    },
    active() {
      const at = now();
      return (activeAll.all() as AlertRow[])
        .filter((row) => !isAlertExpired(storedOf(row), at))
        .map((row) => ({
          userId: row.user_id,
          alert: alertOf(row, at),
          state: JSON.parse(row.state) as AlertState,
          revision: row.revision,
        }));
    },
    recordWatch({ userId, alert, revision }, state) {
      watch.run(JSON.stringify(state), userId, alert.id, revision);
    },
    recordFire: db.transaction((checked: CheckedAlert, state: AlertState, fire: AlertFire, message: string) => {
      const { userId, alert, revision } = checked;
      const status = alert.firing === "once" ? "triggered" : "active";
      const when = new Date(fire.at).toISOString();
      const changed = fireStmt.run(JSON.stringify(state), status, when, status, when, userId, alert.id, revision).changes;
      if (changed === 0) return null;
      const notice = addNotice(userId, alert.id, alert.symbol ?? "", fire, message);
      trimNotices.run(userId, userId);
      return notice;
    }),
    recordWatchlistRound: db.transaction(
      (checked: CheckedAlert, state: AlertState, fires: ReadonlyArray<{ symbol: string; fire: AlertFire; message: string }>): AlertNotice[] => {
        const { userId, alert, revision } = checked;
        const lastFired = fires.length > 0 ? new Date(Math.max(...fires.map((f) => f.fire.at))).toISOString() : alert.lastFiredAt;
        if (roundFired.run(JSON.stringify(state), lastFired, userId, alert.id, revision).changes === 0) return [];
        const notices = fires.map(({ symbol, fire, message }) => addNotice(userId, alert.id, symbol, fire, message));
        if (notices.length > 0) trimNotices.run(userId, userId);
        // A round with more fires than the list keeps answers only those still kept.
        return notices.filter((n) => getNotice.get(userId, n.id) !== undefined);
      }
    ),
    recordNotice: db.transaction((userId: number, alertId: string, message: string, at: number) => {
      const notice = addNotice(userId, alertId, "", { at, price: 0, source: "", delayed: false }, message);
      trimNotices.run(userId, userId);
      return notice;
    }),
    recordDeliveries(userId, noticeId, deliveries) {
      setDeliveries.run(JSON.stringify(deliveries), userId, noticeId);
    },
    notices(userId, limit = 50) {
      const rows = latestNotices.all(userId, Math.max(1, Math.min(limit, NOTICES_KEPT))) as NoticeRow[];
      return { notices: rows.map(noticeOf), unseen: (unseenCount.get(userId) as { n: number }).n };
    },
    markSeen(userId, upTo) {
      if (upTo === undefined) seenAll.run(userId);
      else seenUpTo.run(userId, upTo);
    },
  };
}
