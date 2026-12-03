import type { Quote } from "./api";

// The one place the web app polls quotes. Every widget that needs live
// quotes subscribes here with its symbols and how fresh it needs them; the
// hub runs a single timer and sends ONE batched /api/quotes request per tick
// for the union of due symbols, instead of each widget polling on its own.
// Each symbol is refreshed at the fastest interval any of its subscribers asked for.

export type QuoteState = {
  quote: Quote | undefined;
  /** Time of the last successful fetch for this symbol (0 if none yet). */
  updatedAt: number;
  /** The last fetch's error, cleared by the next success. */
  error: Error | null;
};

/** Fetches quotes keyed by the symbol they were requested as. */
export type QuoteFetcher = (symbols: string[]) => Promise<Record<string, Quote>>;

type Options = {
  tickMs?: number;
  /** Max symbols per request (the server caps /api/quotes at 150). */
  maxBatch?: number;
  /** Skip polling while true (default: the browser tab is hidden). */
  isPaused?: () => boolean;
};

type Subscription = { symbols: string[]; intervalMs: number; listener: () => void };

const defaultIsPaused = () => typeof document !== "undefined" && document.visibilityState === "hidden";

export class QuoteHub {
  private readonly subs = new Set<Subscription>();
  private readonly states = new Map<string, QuoteState>();
  private readonly lastRequested = new Map<string, number>();
  private readonly inflight = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private kickScheduled = false;
  private readonly tickMs: number;
  private readonly maxBatch: number;
  private readonly isPaused: () => boolean;
  /** Increments on every state change; lets React hooks detect updates cheaply. */
  version = 0;

  constructor(
    private readonly fetchQuotes: QuoteFetcher,
    opts: Options = {}
  ) {
    this.tickMs = opts.tickMs ?? 250;
    this.maxBatch = opts.maxBatch ?? 150;
    this.isPaused = opts.isPaused ?? defaultIsPaused;
  }

  subscribe(symbols: string[], intervalMs: number, listener: () => void): () => void {
    const sub: Subscription = { symbols: [...new Set(symbols)], intervalMs, listener };
    this.subs.add(sub);
    if (!this.timer) this.timer = setInterval(() => this.tick(), this.tickMs);
    // Fetch new symbols right away, but on a microtask so every widget that
    // subscribes in the same render commit lands in one batched request.
    if (!this.kickScheduled) {
      this.kickScheduled = true;
      queueMicrotask(() => {
        this.kickScheduled = false;
        this.tick();
      });
    }
    return () => {
      this.subs.delete(sub);
      if (this.subs.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  }

  get(symbol: string): QuoteState | undefined {
    return this.states.get(symbol);
  }

  /** One polling pass: request every subscribed symbol that is due. */
  tick(): void {
    if (this.subs.size === 0 || this.isPaused()) return;
    const now = Date.now();
    const intervalBySymbol = new Map<string, number>();
    for (const sub of this.subs) {
      for (const s of sub.symbols) {
        intervalBySymbol.set(s, Math.min(intervalBySymbol.get(s) ?? Infinity, sub.intervalMs));
      }
    }
    const due: string[] = [];
    for (const [s, interval] of intervalBySymbol) {
      if (this.inflight.has(s)) continue;
      const last = this.lastRequested.get(s);
      if (last === undefined || now - last >= interval) due.push(s);
    }
    for (let i = 0; i < due.length; i += this.maxBatch) {
      void this.request(due.slice(i, i + this.maxBatch), now);
    }
  }

  private async request(symbols: string[], now: number): Promise<void> {
    for (const s of symbols) {
      this.inflight.add(s);
      this.lastRequested.set(s, now);
    }
    try {
      const bySymbol = await this.fetchQuotes(symbols);
      const at = Date.now();
      for (const s of symbols) {
        const quote = bySymbol[s];
        const prev = this.states.get(s);
        this.states.set(
          s,
          quote
            ? { quote, updatedAt: at, error: null }
            : { quote: prev?.quote, updatedAt: prev?.updatedAt ?? 0, error: new Error(`No quote for ${s}`) }
        );
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      for (const s of symbols) {
        const prev = this.states.get(s);
        this.states.set(s, { quote: prev?.quote, updatedAt: prev?.updatedAt ?? 0, error });
      }
    } finally {
      for (const s of symbols) this.inflight.delete(s);
    }
    this.version++;
    for (const sub of this.subs) {
      if (sub.symbols.some((s) => symbols.includes(s))) sub.listener();
    }
  }
}
