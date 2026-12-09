import { describe, expect, it } from "vitest";
import { createSignInThrottle } from "./signInThrottle.js";

// Failed password sign-ins are limited for the one Owner Account (#17), whoever tries.

function throttleAt(start = 0) {
  let now = start;
  const throttle = createSignInThrottle({ maxFailures: 3, windowMs: 60_000, now: () => now });
  return { throttle, advance: (ms: number) => (now += ms) };
}

describe("sign-in throttle", () => {
  it("allows attempts until the failures in the window reach the limit", () => {
    const { throttle } = throttleAt();
    throttle.recordFailure();
    throttle.recordFailure();
    expect(throttle.retryAfterMs()).toBe(0);
    throttle.recordFailure();
    expect(throttle.retryAfterMs()).toBe(60_000);
  });

  it("allows attempts again once the window since the first failure has passed", () => {
    const { throttle, advance } = throttleAt();
    throttle.recordFailure();
    advance(10_000);
    throttle.recordFailure();
    throttle.recordFailure();
    expect(throttle.retryAfterMs()).toBe(50_000);
    advance(50_000);
    expect(throttle.retryAfterMs()).toBe(0);
  });

  it("forgets earlier failures after a successful sign-in", () => {
    const { throttle } = throttleAt();
    throttle.recordFailure();
    throttle.recordFailure();
    throttle.recordSuccess();
    throttle.recordFailure();
    throttle.recordFailure();
    expect(throttle.retryAfterMs()).toBe(0);
  });
});
