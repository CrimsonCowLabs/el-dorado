// Clean stop (issue #16): close every store when the process is told to stop.
// Closing a WAL-mode SQLite database checkpoints it, so after a clean stop terminal.db
// holds every row itself instead of leaving them in terminal.db-wal.

export type Closable = { name: string; close(): void };

type Log = (message: string) => void;

// Closes each store in order. A store whose close throws is logged and skipped, so the
// rest still close.
export function closeAll(stores: readonly Closable[], log: Log = console.error): void {
  for (const store of stores) {
    try {
      store.close();
    } catch (err) {
      log(`Failed to close ${store.name} on shutdown: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

type SignalSource = { once(signal: "SIGTERM" | "SIGINT", listener: () => void): unknown };

// On SIGTERM or SIGINT, closes the stores and exits 0. Node as PID 1 (Docker) has no
// default SIGTERM handling, so without this `docker stop` waits 10s and SIGKILLs us.
export function closeOnShutdown(
  stores: readonly Closable[],
  {
    proc = process,
    exit = (code: number) => process.exit(code),
    log = console.error,
  }: { proc?: SignalSource; exit?: (code: number) => void; log?: Log } = {}
): void {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    proc.once(signal, () => {
      closeAll(stores, log);
      exit(0);
    });
  }
}
