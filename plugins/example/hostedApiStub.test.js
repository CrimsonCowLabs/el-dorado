import { afterEach, describe, expect, it } from "vitest";
import { DEMO_HOSTED_TOKEN, startHostedApiStub } from "./hostedApiStub.js";

describe("hostedApiStub", () => {
  /** @type {{ baseUrl: string; close: () => Promise<void>; setStatus: (mode: "ok" | "not-included" | "timeout") => void }} */
  let stub;

  afterEach(async () => {
    await stub?.close();
  });

  it("rejects a request with no bearer token", async () => {
    stub = await startHostedApiStub();
    const res = await fetch(`${stub.baseUrl}/proverb`);
    expect(res.status).toBe(401);
  });

  it("rejects the wrong bearer token", async () => {
    stub = await startHostedApiStub();
    const res = await fetch(`${stub.baseUrl}/proverb`, { headers: { Authorization: "Bearer wrong" } });
    expect(res.status).toBe(401);
  });

  it("accepts the demo token and returns a proverb for the requested topic", async () => {
    stub = await startHostedApiStub();
    const res = await fetch(`${stub.baseUrl}/proverb?topic=patience`, { headers: { Authorization: `Bearer ${DEMO_HOSTED_TOKEN}` } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.topic).toBe("patience");
    expect(typeof body.proverb).toBe("string");
    expect(typeof body.servedAt).toBe("string");
  });

  it("simulates a 429 regardless of the bearer token", async () => {
    stub = await startHostedApiStub();
    const res = await fetch(`${stub.baseUrl}/proverb?simulate=rate-limited`, { headers: { Authorization: `Bearer ${DEMO_HOSTED_TOKEN}` } });
    expect(res.status).toBe(429);
  });

  it("simulates a Deprecation header on an otherwise normal response", async () => {
    stub = await startHostedApiStub();
    const res = await fetch(`${stub.baseUrl}/proverb?simulate=deprecated`, { headers: { Authorization: `Bearer ${DEMO_HOSTED_TOKEN}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("deprecation")).toBe("true");
  });

  describe("/status, the example plugin's statusPath (eodgooch/OpenTerminal#180)", () => {
    const withDemoToken = { headers: { Authorization: `Bearer ${DEMO_HOSTED_TOKEN}` } };

    it("answers 200 to the demo token and 401 to any other", async () => {
      stub = await startHostedApiStub();
      expect((await fetch(`${stub.baseUrl}/status`, withDemoToken)).status).toBe(200);
      expect((await fetch(`${stub.baseUrl}/status`, { headers: { Authorization: "Bearer wrong" } })).status).toBe(401);
    });

    it("answers 403 once switched to not-included, and 200 again once switched back", async () => {
      stub = await startHostedApiStub();
      stub.setStatus("not-included");
      expect((await fetch(`${stub.baseUrl}/status`, withDemoToken)).status).toBe(403);
      stub.setStatus("ok");
      expect((await fetch(`${stub.baseUrl}/status`, withDemoToken)).status).toBe(200);
    });

    it("never answers once switched to timeout, and still closes", async () => {
      stub = await startHostedApiStub();
      stub.setStatus("timeout");
      await expect(fetch(`${stub.baseUrl}/status`, { ...withDemoToken, signal: AbortSignal.timeout(100) })).rejects.toThrow();
    });
  });
});
