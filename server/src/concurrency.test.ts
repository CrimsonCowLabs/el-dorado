import { describe, expect, it } from "vitest";
import { createPacer, mapWithConcurrency } from "./concurrency.js";

describe("mapWithConcurrency", () => {
  it("preserves result order regardless of completion order", async () => {
    const delays = [30, 10, 20, 0, 15];
    const results = await mapWithConcurrency(delays, 2, (ms, i) => new Promise<number>((r) => setTimeout(() => r(i), ms)));
    expect(results).toEqual([0, 1, 2, 3, 4]);
  });

  it("never runs more than `limit` calls at once", async () => {
    let active = 0;
    let maxActive = 0;
    const items = Array.from({ length: 20 }, (_, i) => i);
    await mapWithConcurrency(items, 3, async (i) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return i;
    });
    expect(maxActive).toBeLessThanOrEqual(3);
  });

  it("handles an empty list", async () => {
    const results = await mapWithConcurrency([] as number[], 5, async (i) => i);
    expect(results).toEqual([]);
  });
});

describe("createPacer", () => {
  it("runs at most `concurrency` calls at once, in the order they were asked for", async () => {
    const pacer = createPacer({ concurrency: 2, spacingMs: 0 });
    let active = 0;
    let maxActive = 0;
    const started: number[] = [];
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        pacer.run(async () => {
          started.push(i);
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 2));
          active--;
          return i;
        })
      )
    );
    expect(maxActive).toBe(2);
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("starts calls at least `spacingMs` apart", async () => {
    let clock = 0;
    const slept: number[] = [];
    const pacer = createPacer({
      concurrency: 5,
      spacingMs: 100,
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
        clock += ms;
      },
    });
    const startedAt: number[] = [];
    await Promise.all([1, 2, 3].map(() => pacer.run(async () => startedAt.push(clock))));
    expect(startedAt).toEqual([0, 100, 200]);
    expect(slept).toEqual([100, 100]);
  });

  it("frees a slot when a call throws, and passes the error on", async () => {
    const pacer = createPacer({ concurrency: 1, spacingMs: 0 });
    await expect(pacer.run(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(pacer.run(async () => 7)).resolves.toBe(7);
  });
});

describe("createPacer with a call that throws before returning a promise", () => {
  it("frees its slot and rejects", async () => {
    const pacer = createPacer({ concurrency: 1, spacingMs: 0 });
    await expect(pacer.run((() => { throw new Error("sync"); }) as () => Promise<never>)).rejects.toThrow("sync");
    await expect(pacer.run(async () => 1)).resolves.toBe(1);
  });
});
