/** Like `Promise.all(items.map(fn))`, but runs at most `limit` calls concurrently
 * instead of firing every call at once — for fanning out to third-party APIs
 * that expect callers to stay under a request-rate budget. */
export async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;

  async function worker(): Promise<void> {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Runs async calls one queue at a time: see createPacer. */
export interface Pacer {
  /** Runs `fn` once fewer than `concurrency` paced calls are running and at least `spacingMs`
   * after the last one started, in the order they were asked for. */
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * A FIFO queue that runs at most `concurrency` calls at once and starts them at least
 * `spacingMs` apart, for upstream fetches that many callers may ask for at once (a Plugin
 * reading the daily history of a whole watchlist, #147) and that must not crowd out the
 * fetches a user is waiting on, such as the quotes on screen. A call that throws frees its
 * slot like one that returns.
 */
export function createPacer({
  concurrency,
  spacingMs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}: {
  concurrency: number;
  spacingMs: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}): Pacer {
  const waiting: Array<() => void> = [];
  let running = 0;
  let lastStart = -Infinity;
  let starting = false;

  async function startNext(): Promise<void> {
    if (starting) return;
    starting = true;
    try {
      while (running < concurrency && waiting.length > 0) {
        const wait = lastStart + spacingMs - now();
        if (wait > 0) await sleep(wait);
        lastStart = now();
        running++;
        waiting.shift()!();
      }
    } finally {
      starting = false;
    }
  }

  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push(() => {
          // Started now, inside a promise, so a call that throws before returning one frees its slot too.
          new Promise<T>((started) => started(fn()))
            .then(resolve, reject)
            .finally(() => {
              running--;
              void startNext();
            });
        });
        void startNext();
      });
    },
  };
}
