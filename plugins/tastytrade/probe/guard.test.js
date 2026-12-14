import { describe, expect, it, vi } from "vitest";
import { assertSandboxBaseUrl, guardMarketDataFetch, guardSandboxFetch, ProbeGuardError } from "./guard.js";

const ok = () => vi.fn(async () => new Response("{}", { status: 200 }));

describe("the market-data guard", () => {
  it.each([
    "https://api.tastyworks.com/accounts/5WT0001/orders",
    "https://api.tastyworks.com/accounts/5WT0001/orders/dry-run",
    "https://api.tastyworks.com/accounts/5WT0001/orders/live?per-page=1",
    "https://api.tastyworks.com/accounts/5WT0001/ORDERS",
    "https://api.tastyworks.com/accounts/5WT0001/%6Frders",
    "https://api.tastyworks.com/accounts/x/complex-orders",
  ])("refuses %s without sending it", async (url) => {
    const fetch = ok();
    await expect(guardMarketDataFetch(fetch)(url, { method: "GET", headers: {} })).rejects.toThrow(ProbeGuardError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses anything but a GET, except the token call", async () => {
    const fetch = ok();
    const guarded = guardMarketDataFetch(fetch);
    await expect(guarded("https://api.tastyworks.com/market-data/by-type?equity=SPY", { method: "POST", headers: {} })).rejects.toThrow(ProbeGuardError);
    await expect(guarded("https://api.tastyworks.com/x", { method: "DELETE", headers: {} })).rejects.toThrow(ProbeGuardError);
    await guarded("https://api.tastyworks.com/oauth/token", { method: "POST", headers: {} });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refuses a host other than production's", async () => {
    const fetch = ok();
    await expect(guardMarketDataFetch(fetch)("https://api.cert.tastyworks.com/market-data/by-type", { method: "GET", headers: {} })).rejects.toThrow(
      ProbeGuardError
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("lets a read-only GET through, refusing to follow a redirect", async () => {
    const fetch = ok();
    await guardMarketDataFetch(fetch)("https://api.tastyworks.com/market-time/equities/sessions/current", { method: "GET", headers: {} });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].redirect).toBe("error");
  });
});

describe("the sandbox guard", () => {
  it("accepts only the hard-coded sandbox host", () => {
    expect(() => assertSandboxBaseUrl("https://api.cert.tastyworks.com")).not.toThrow();
    for (const url of ["https://api.tastyworks.com", "https://api.cert.tastyworks.com.evil.test", "http://api.cert.tastyworks.com", ""]) {
      expect(() => assertSandboxBaseUrl(url)).toThrow(ProbeGuardError);
    }
  });

  it("refuses a request to any other host without sending it", async () => {
    const fetch = ok();
    const guarded = guardSandboxFetch(fetch);
    await expect(guarded("https://api.tastyworks.com/accounts/5WT0001/orders", { method: "POST", headers: {} })).rejects.toThrow(ProbeGuardError);
    expect(fetch).not.toHaveBeenCalled();
    await guarded("https://api.cert.tastyworks.com/accounts/5WT0001/orders", { method: "POST", headers: {} });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].redirect).toBe("error");
  });
});
