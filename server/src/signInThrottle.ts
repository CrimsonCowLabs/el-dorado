// Limits failed password sign-ins (#17, ADR-0016). It was made for the one Owner Account, and
// /setup still makes only the first User, so the count is the server's, not a caller's: the web app's proxy is the API's only browser
// caller, and an IP it relays can be forged unless TRUST_PROXY is set. An attacker can delay the
// owner's password sign-in by up to one window, never lock it for longer. Kept in memory: a
// restart of the API clears it.

export interface SignInThrottle {
  /** 0 while an attempt is allowed, else how long until the next one is. */
  retryAfterMs(): number;
  recordFailure(): void;
  recordSuccess(): void;
}

export function createSignInThrottle({
  maxFailures = 5,
  windowMs = 15 * 60 * 1000,
  now = Date.now,
}: { maxFailures?: number; windowMs?: number; now?: () => number } = {}): SignInThrottle {
  let window: { startedAt: number; failures: number } | null = null;

  const current = () => {
    if (window && now() - window.startedAt >= windowMs) window = null;
    return window;
  };

  return {
    retryAfterMs() {
      const w = current();
      if (!w || w.failures < maxFailures) return 0;
      return w.startedAt + windowMs - now();
    },
    recordFailure() {
      const w = current();
      if (w) w.failures += 1;
      else window = { startedAt: now(), failures: 1 };
    },
    recordSuccess() {
      window = null;
    },
  };
}
