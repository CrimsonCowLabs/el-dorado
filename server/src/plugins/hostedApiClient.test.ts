import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHostedApiClient, hostedApiStatus } from "./hostedApiClient.js";

/**
 * A tiny stand-in for a plugin's hosted API (ADR-0008, eodgooch/OpenTerminal#146). Counts requests per path so
 * tests can assert a cache hit never reaches the network, and lets each test script a
 * canned response (status, body, headers) per path so every failure mode is reachable
 * without a real external service.
 */
function startStub() {
  const hits: Record<string, number> = {};
  const requests: { method: string; path: string; contentType?: string; body: string }[] = [];
  let script: Record<string, { status: number; body?: unknown; headers?: Record<string, string>; delayMs?: number }> = {};
  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    hits[path] = (hits[path] ?? 0) + 1;
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", async () => {
      const delayMs = script[path]?.delayMs;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      requests.push({ method: req.method ?? "", path, contentType: req.headers["content-type"], body });
      const authHeader = req.headers.authorization ?? "";
      const step = script[path] ?? { status: 200, body: { ok: true } };
      for (const [name, value] of Object.entries(step.headers ?? {})) res.setHeader(name, value);
      if (step.status === 204) {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(step.status, { "content-type": "application/json" });
      res.end(JSON.stringify({ ...((step.body as object) ?? {}), authHeader, method: req.method }));
    });
  });
  return {
    server,
    hits,
    requests,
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
    expect(rejected).toEqual({ ok: false, reason: "invalid-key", deprecated: false, status });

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
    expect(result).toEqual({ ok: false, reason: "rate-limited", deprecated: false, status: 429 });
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
    // `status` (Plugin API 2.3.0, #39): what the hosted API answered, when it answered.
    expect(result).toEqual({ ok: false, reason: "unreachable", deprecated: false, status: 500 });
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
      await expect(client.get("/proverb")).resolves.toEqual({
        ok: false,
        reason: "unreachable",
        deprecated: false,
        status: 200,
      });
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
    expect(result).toEqual({ ok: false, reason: "rate-limited", deprecated: true, status: 429 });
  });

  it("reads the license key on each call, not when the client is built (eodgooch/OpenTerminal#179)", async () => {
    delete process.env.ELDORADO_LICENSE_KEY;
    const client = createHostedApiClient(freshPluginId(), baseUrl);
    process.env.ELDORADO_LICENSE_KEY = "key-set-later-1234";
    const result = await client.get("/proverb");
    expect(result.ok && result.data).toMatchObject({ authHeader: "Bearer key-set-later-1234" });
  });

  it("never serves a response cached under one key once the key is replaced (eodgooch/OpenTerminal#179)", async () => {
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

  it("doesn't cache a read that was in flight when a 401/403 purged the plugin's cache", async () => {
    process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
    const pluginId = freshPluginId();
    stub.setScript({
      "/slow": { status: 200, body: { premium: true }, delayMs: 50 },
      "/proverb": { status: 401, body: { error: "lapsed" } },
    });
    const client = createHostedApiClient(pluginId, baseUrl);
    const slowRead = client.get("/slow");
    await new Promise((r) => setTimeout(r, 10));
    await client.get("/proverb"); // the 401 purges while /slow is in flight
    await slowRead;
    await client.get("/slow");
    expect(stub.hits["/slow"]).toBe(2);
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

  // Plugin API 2.3.0 (#39): writes to the plugin's own hosted API, for e.g. congress-pro's
  // Follows (CrimsonCowLabs/el-dorado-plugins#10).
  describe("send (writes)", () => {
    it("sends the method, the key as a bearer token and a JSON body, and returns the hosted data", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      stub.setScript({ "/follows": { status: 201, body: { id: 7 } } });
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      const result = await client.send("POST", "/follows", { ticker: "NVDA" });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error("unreachable");
      expect(result.data).toMatchObject({ id: 7, authHeader: "Bearer demo-key-123", method: "POST" });
      expect(stub.requests).toEqual([
        { method: "POST", path: "/follows", contentType: "application/json", body: '{"ticker":"NVDA"}' },
      ]);
    });

    it.each(["PUT", "PATCH", "DELETE"] as const)("sends a %s", async (method) => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      const result = await client.send(method, "/follows/1");
      expect(result.ok).toBe(true);
      expect(stub.requests[0]).toMatchObject({ method, path: "/follows/1" });
    });

    it("sends no body and no content-type when there is no body", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await client.send("DELETE", "/follows/1");
      expect(stub.requests[0]).toEqual({ method: "DELETE", path: "/follows/1", contentType: undefined, body: "" });
    });

    it("answers a 2xx with no body (204) as ok with data null", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      stub.setScript({ "/follows/1": { status: 204 } });
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await expect(client.send("DELETE", "/follows/1")).resolves.toEqual({ ok: true, data: null, deprecated: false });
    });

    it("is never served from the cache: every write reaches the hosted API", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await client.send("POST", "/follows", { ticker: "NVDA" });
      await client.send("POST", "/follows", { ticker: "NVDA" });
      expect(stub.hits["/follows"]).toBe(2);
    });

    it("clears the plugin's cached reads, so a read right after a write is fresh", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await client.get("/follows");
      await client.get("/members");
      await client.send("POST", "/follows", { ticker: "NVDA" });
      await client.get("/follows");
      await client.get("/members");
      expect(stub.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
        "GET /follows",
        "GET /members",
        "POST /follows",
        "GET /follows",
        "GET /members",
      ]);
    });

    it("clears the cached reads after a failed write too: the write may have been applied", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      stub.setScript({ "/follows": { status: 200, body: { list: [] } }, "/follows/x": { status: 500 } });
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await client.get("/follows");
      await client.send("DELETE", "/follows/x");
      await client.get("/follows");
      expect(stub.hits["/follows"]).toBe(2);
    });

    it("doesn't cache a read that was in flight when a write purged: its answer may predate the write", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      stub.setScript({ "/follows": { status: 200, body: { list: ["before"] }, delayMs: 50 } });
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      const slowRead = client.get("/follows"); // answered after the write below
      await new Promise((r) => setTimeout(r, 10));
      await client.send("PUT", "/follows/NVDA"); // another path, so it isn't delayed too
      await slowRead;
      await client.get("/follows");
      expect(stub.hits["/follows"]).toBe(2); // the slow read's answer wasn't cached
    });

    it("leaves another plugin's cached reads alone", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const other = createHostedApiClient(freshPluginId(), baseUrl);
      await other.get("/follows");
      await createHostedApiClient(freshPluginId(), baseUrl).send("POST", "/follows", {});
      await other.get("/follows");
      expect(stub.requests.filter((r) => r.method === "GET")).toHaveLength(1);
    });

    it("reports missing-key and never calls the hosted API when there is no key", async () => {
      delete process.env.ELDORADO_LICENSE_KEY;
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await expect(client.send("POST", "/follows", {})).resolves.toEqual({
        ok: false,
        reason: "missing-key",
        deprecated: false,
      });
      expect(stub.requests).toHaveLength(0);
    });

    it.each([
      [401, "invalid-key"],
      [403, "invalid-key"],
      [429, "rate-limited"],
      [409, "unreachable"],
      [422, "unreachable"],
    ] as const)("classifies a %i as %s and carries the status, so a plugin can tell a 409 from an outage", async (status, reason) => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      stub.setScript({ "/follows": { status, body: { error: "no" } } });
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await expect(client.send("POST", "/follows", {})).resolves.toEqual({ ok: false, reason, deprecated: false, status });
    });

    it("classifies a connection failure as unreachable, with no status", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const client = createHostedApiClient(freshPluginId(), "http://127.0.0.1:1");
      await expect(client.send("POST", "/follows", {})).resolves.toEqual({
        ok: false,
        reason: "unreachable",
        deprecated: false,
      });
    });

    it("never throws on a body JSON can't carry, and sends nothing", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      const client = createHostedApiClient(freshPluginId(), baseUrl);
      await expect(client.send("POST", "/follows", circular)).resolves.toEqual({
        ok: false,
        reason: "unreachable",
        deprecated: false,
      });
      expect(stub.requests).toHaveLength(0);
    });

    it("updates the plugin's status from a write's answer on the statusPath client", async () => {
      process.env.ELDORADO_LICENSE_KEY = "demo-key-123";
      const pluginId = freshPluginId();
      stub.setScript({ "/follows": { status: 403, body: { error: "not included" } } });
      const client = createHostedApiClient(pluginId, baseUrl, { recordsStatus: true });
      await client.send("POST", "/follows", {});
      expect(hostedApiStatus(pluginId)).toBe("not-included");
    });
  });
});
