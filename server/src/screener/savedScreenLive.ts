// The real reads and writes behind the saved screens' run after the close (#203,
// savedScreenJob.ts): a screen resolved and run as the Screener API runs one, on bulk history,
// its result and notice kept in one transaction, and the notice sent by the User's channels as a
// fired Price Alert's is. Kept apart from the job so its tests never open a database or the market.
import type Database from "better-sqlite3";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { deliver, userChannels } from "../priceAlerts/delivery.js";
import { deliverNotice } from "../priceAlerts/job.js";
import type { PriceAlertStore } from "../priceAlerts/store.js";
import { bulkHistory } from "../routes/screens.js";
import { resolveScreen, screenAnswer, type ResolveScreenDeps } from "./resolve.js";
import type { SavedScreenStore } from "./saved.js";
import { SAVED_SCREEN_TIME_BOUND_MS, type SavedScreenJobDeps } from "./savedScreenJob.js";
import { runScreen } from "./screen.js";

/** The `alertId` a saved screen's notice is kept under, beside the alerts' own. */
export const screenNoticeSource = (screenId: string) => `screen:${screenId}`;

export function liveSavedScreenDeps(
  db: Database.Database,
  { saved, notices, watchlist, indicators }: { saved: SavedScreenStore; notices: PriceAlertStore; watchlist: ResolveScreenDeps["watchlist"]; indicators: IndicatorRegistry }
): SavedScreenJobDeps {
  const keep = db.transaction((userId: number, screenId: string, date: string, result: Parameters<SavedScreenStore["finishRun"]>[4], message: string | null) => {
    if (!saved.finishRun(userId, screenId, date, new Date().toISOString(), result)) return { recorded: false, noticeId: null };
    const notice = message === null ? null : notices.recordNotice(userId, screenNoticeSource(screenId), message, Date.now());
    return { recorded: true, noticeId: notice?.id ?? null };
  });
  return {
    store: saved,
    resolve: (userId, screen) => resolveScreen({ watchlist, indicators }, userId, screen),
    run: (conditions, symbols) => runScreen({ registry: indicators, readHistory: bulkHistory, timeBoundMs: SAVED_SCREEN_TIME_BOUND_MS }, conditions, symbols),
    answer: (screen, resolved, run) => screenAnswer(indicators, screen, resolved, { ...run, timeBoundMs: SAVED_SCREEN_TIME_BOUND_MS }),
    record: (userId, screen, date, result, message) => keep(userId, screen.id, date, result, message),
    deliver: (userId, noticeId, name, message) =>
      deliverNotice(
        { store: notices, channels: userChannels, deliver: (configs, delivery) => deliver(configs, delivery) },
        userId,
        { id: noticeId, message },
        `El Dorado: ${name} screen`,
        `screen "${name}"`
      ),
  };
}
