import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostedApiClient } from "./hostedApiClient.js";

/**
 * A tiny stand-in for a plugin's hosted API (ADR-0008, #146). Counts requests per path so
 * tests can assert a cache hit never reaches the network, and lets each test script a
 * canned response (status, body, headers) per path so every failure mode is reachable
 * without a real external service.
 */
function startStub() {
  const hits: Record<string, number> = {};
  let script: Record<string, { status: number; body?: unknown; headers?: Record<string, string> }> = {};
  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    hits[path] = (hits[path] ?? 0) + 1;
    const authHeader = req.headers.authorization ?? "";
    const step = script[path] ?? { status: 200, body: { ok: true } };
    for (const [name, value] of Object.entries(step.headers ?? {})) res.setHeader(name, value);
    res.writeHead(step.status, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...((step.body as object) ?? {}), authHeader }));
  });
  return {
    server,
    hits,
    setScript(next: typeof script) {
      script = next;
    },
    async listen(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      return `http://127.0.0.1:${port}`;
    },
    close(): Promise<void> {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

const ORIGINAL_ENV = process.env.ELDORADO_LICENSE_KEY;

describe("createHostedApiClient", () => {
  let stub: ReturnType<typeof startStub>;
  let baseUrl: string;

  beforeEach(async () => {
    stub = startStub();
    baseUrl = await stub.listen();
  });

  afterEach(async () => {
    await stub.close();
    if (ORIGINAL_ENV === undefined) delete process.env.ELDORADO_LICENSE_KEY;
    else process.env.ELDORADO_LICENSE_KEY = ORIGINAL_ENV;
  });

  // Each test uses its own pluginId: the hosted client's cache keys are scoped by pluginId
  // (license-proxy:<pluginId>:<key fingerprint>:<path>) and that cache is a module-level singleton shared
  // across this whole file, so a shared id would let one test's cached entry leak into the
  // next instead of each test exercising its own, fresh cache state.
  let n = 0;
  const freshPluginId = () => `example-${++n}`;

  it("reports missing-key and never calls the hosted API when ELDORADO_LICENSE_KEY is unset", async () => {
    delete process.env.ELDORADO_LICENSE_KEY;
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    const result = await client.get("/proverb");
    expect(result).toEqual({ ok: false, reason: "missing-key", deprecated: false });
    expect(stub.hits["/proverb"]).toBeUndefined();
  });

  // ADR-0015: a clean break to El Dorado names, with no fallback to the old ones.
  it("ignores the old OPENTERMINAL_LICENSE_KEY", async () => {
    delete process.env.ELDORADO_LICENSE_KEY;
    process.env.OPENTERMINAL_LICENSE_KEY = "old-name-key-1234";
    try {
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      const result = await client.get("/proverb");
      expect(result).toEqual({ ok: false, reason: "missing-key", deprecated: false });
      expect(stub.hits["/proverb"]).toBeUndefined();
    } finally {
      delete process.env.OPENTERMINAL_LICENSE_KEY;
    }
  });

  it("attaches the license key as a bearer token and returns the hosted data on success", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({ "/proverb": { status: 200, body: { proverb: "buy low" } } });
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    const result = await client.get("/proverb");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.data).toMatchObject({ proverb: "buy low", authHeader: "Bearer demo-key-123" });
    expect(result.deprecated).toBe(false);
  });

  it("serves a repeat call within the cache window from cache, without hitting the hosted API again", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({ "/proverb": { status: 200, body: { proverb: "buy low" } } });
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    await client.get("/proverb");
    await client.get("/proverb");
    expect(stub.hits["/proverb"]).toBe(1);
  });

  it.each([401, 403])("classifies a %i as invalid-key and purges the whole plugin's cache", async (status) => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    const pluginId = freshPluginId();
    stub.setScript({
      "/other": { status: 200, body: { proverb: "cached one" } },
      "/proverb": { status, body: { error: "nope" } },
    });
    const client = createHostedApiClient(pluginId, baseUrl);
    // Prime a different path's cache entry for the same plugin first.
    await client.get("/other");

    const rejected = await client.get("/proverb");
    expect(rejected).toEqual({ ok: false, reason: "invalid-key", deprecated: false });

    // The 401/403 must purge the *whole plugin's* cache, not just /proverb: a repeat call
    // to the already-cached /other path must now re-hit the hosted API too.
    await client.get("/other");
    expect(stub.hits["/other"]).toBe(2);
  });

  it("classifies a 429 as rate-limited and does not cache the failure", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({ "/proverb": { status: 429, body: { error: "slow down" } } });
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    const result = await client.get("/proverb");
    expect(result).toEqual({ ok: false, reason: "rate-limited", deprecated: false });
    await client.get("/proverb");
    expect(stub.hits["/proverb"]).toBe(2);
  });

  it("classifies a connection failure (nothing listening) as unreachable", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    // Port 1 is a reserved/privileged port nothing will ever be listening on in a test
    // sandbox, so this fails fast with a connection error rather than a real timeout.
    const client = createHostedApiClient(freshPluginId(), "http://127.0.0.1:1");
    const result = await client.get("/proverb");
    expect(result).toEqual({ ok: false, reason: "unreachable", deprecated: false });
  });

  it("classifies a 500 as unreachable", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({ "/proverb": { status: 500, body: { error: "boom" } } });
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    const result = await client.get("/proverb");
    expect(result).toEqual({ ok: false, reason: "unreachable", deprecated: false });
  });

  it("classifies a 200 with a malformed (non-JSON) body as unreachable instead of throwing", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    // Bypasses the stub's own JSON.stringify to send a raw, invalid body with a 200 status --
    // e.g. a misconfigured hosted API, or a CDN/proxy error page served with the wrong status.
    const server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("not json");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const client = createHostedApiClient(freshPluginId(), `http://127.0.0.1:${port}`);
      await expect(client.get("/proverb")).resolves.toEqual({ ok: false, reason: "unreachable", deprecated: false });
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it("surfaces a Deprecation response header as deprecated:true on a successful response", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({
      "/proverb": { status: 200, body: { proverb: "buy low" }, headers: { Deprecation: "true" } },
    });
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    const result = await client.get("/proverb");
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.deprecated).toBe(true);
  });

  it("surfaces a Deprecation response header as deprecated:true alongside a classified failure", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({
      "/proverb": { status: 429, body: { error: "slow down" }, headers: { Deprecation: "true" } },
    });
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    const result = await client.get("/proverb");
    expect(result).toEqual({ ok: false, reason: "rate-limited", deprecated: true });
  });

  it("reads the license key on each call, not when the client is built (#179)", async () => {
    delete process.env.ELDORADO_LICENSE_KEY;
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    process.env.ELDORADO_LICENSE_KEY = "key-set-later-1234";
    const result = await client.get("/proverb");
    expect(result.ok && result.data).toMatchObject({ authHeader: "Bearer key-set-later-1234" });
  });

  it("never serves a response cached under one key once the key is replaced (#179)", async () => {
    process.env.ELDORADO_LICENSE_KEY = "first-account-key";
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    await client.get("/proverb"); // cached under the first key

    process.env.ELDORADO_LICENSE_KEY = "second-account-key";
    const replaced = await client.get("/proverb");
    expect(stub.hits["/proverb"]).toBe(2);
    expect(replaced.ok && replaced.data).toMatchObject({ authHeader: "Bearer second-account-key" });

    // No more requests: a repeat under the new key is served from its own cache entry, and switching
    // back finds the first key's entry still cached.
    await client.get("/proverb");
    process.env.ELDORADO_LICENSE_KEY = "first-account-key";
    await client.get("/proverb");
    expect(stub.hits["/proverb"]).toBe(2);
  });

  it("purges only the rejected plugin's cache, leaving another plugin's cached entry alone", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    stub.setScript({ "/proverb": { status: 200, body: { proverb: "buy low" } } });
    const other = createHostedApiClient(freshPluginId(), baseUrl);
    await other.get("/proverb"); // cached under the other plugin's own key prefix

    stub.setScript({ "/proverb": { status: 401, body: { error: "nope" } } });
    const rejected = createHostedApiClient(freshPluginId(), baseUrl);
    await rejected.get("/proverb");

    stub.setScript({ "/proverb": { status: 200, body: { proverb: "buy low" } } });
    await other.get("/proverb");
    expect(stub.hits["/proverb"]).toBe(2); // other's first call + rejected's call; its own cache hit added no 3rd
  });
});
