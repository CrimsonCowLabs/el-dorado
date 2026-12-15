// Who the core is calling a Plugin for (Plugin API 2.6.0, ADR-0021, #65). A Broker's credentials
// are each User's own (per-user Plugin Settings), so the core calls a Plugin's Broker, its
// connection check, its AI tools and its router for one User at a time, and the Plugin's
// `getSetting` reads that User's values. The User is carried in an AsyncLocalStorage, so it stays
// with the promises and timers the call starts, and the Plugin API needs no User argument on
// every Broker method.
import { AsyncLocalStorage } from "node:async_hooks";

const acting = new AsyncLocalStorage<number>();

/** Runs `fn` as a call for `userId`: inside it, and the async work it starts, the acting User is them. */
export function actAsUser<T>(userId: number, fn: () => T): T {
  return acting.run(userId, fn);
}

/** The User the core is calling a Plugin for right now, or undefined outside any such call. */
export function actingUserId(): number | undefined {
  return acting.getStore();
}
