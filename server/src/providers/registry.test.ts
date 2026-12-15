import { describe, expect, it } from "vitest";
import { allStats, tracked } from "./registry.js";

// The stats map is module-wide, so each test uses its own provider name.
const statsOf = (name: string) => allStats().find((s) => s.name === name);

describe("tracked", () => {
  it("records a success's latency and time", async () => {
    await tracked("registry-test-ok", async () => 1);
    expect(statsOf("registry-test-ok")).toMatchObject({ ok: 1, failed: 0, lastError: null, lastFailure: null });
    expect(statsOf("registry-test-ok")?.lastSuccess).not.toBeNull();
    expect(statsOf("registry-test-ok")?.lastLatencyMs).not.toBeNull();
  });

  it("records a failure's message and time, for the TopBar's feed lamp", async () => {
    await expect(
      tracked("registry-test-fail", async () => {
        throw new Error("403 Forbidden");
      })
    ).rejects.toThrow("403 Forbidden");
    const s = statsOf("registry-test-fail");
    expect(s).toMatchObject({ ok: 0, failed: 1, lastError: "403 Forbidden", lastSuccess: null });
    expect(s?.lastFailure).not.toBeNull();
  });
});
