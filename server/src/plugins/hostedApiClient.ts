// The hosted-API proxy client ADR-0008 promises every plugin's server routes: it attaches
// the License Key (the ELDORADO_LICENSE_KEY Setting: env, else the key saved on the
// Plugins page, per ADR-0010) as a bearer token to calls against the plugin's own hosted base
// URL, caches successful responses briefly, purges that plugin's whole cache immediately on
// a 401/403 (a lapsed subscription must lose access right away, never serve stale premium
// data from cache), and classifies every failure into one of four reasons a widget can show
// as "unavailable: <reason>". Writes (`send`, Plugin API 2.3.0, #39) are never cached, and
// every write attempt purges the plugin's cache too, so a read right after it is fresh.
//
// Deliberately contains no licensing/entitlement logic (ADR-0008's Plugin API must stay
// generic): this module never decides whether a key is "allowed" anything -- it only
// forwards it and reports what the hosted API said. The hosted API is what accepts or
// rejects.
import { createHash } from "node:crypto";
import type {
  HostedApiClient,
  HostedApiFailureReason,
  HostedApiResult,
  HostedApiWriteMethod,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { cacheDeletePrefix, cacheGet, cacheSet } from "../cache.js";
import { getSetting } from "../config.js";

// Same env-var convention as every server/src/providers/*.ts module: read at module scope
// once, default 9000ms, so one slow/hanging plugin call can't block the request indefinitely.
const FETCH_TIMEOUT_MS = Number(process.env.PROVIDER_FETCH_TIMEOUT_MS) || 9000;

// "A few hours, not days" per ADR-0008: long enough that a widget's ordinary repeat views
// within a session are cache hits (the acceptance criterion this exists for), short enough
// that a plugin's hosted data doesn't go stale for very long.
export const HOSTED_API_CACHE_TTL_MS = 4 * 3_600_000;

// RFC 8594's standard `Deprecation` response header. This repo had no earlier convention for
// signaling deprecation (see AGENTS.md research notes for eodgooch/OpenTerminal#146); this is the one this client
// recognizes. Its value isn't inspected -- presence alone means "please update the plugin".
const DEPRECATION_HEADER = "deprecation";

// HostedApiFailureReason/HostedApiResult/HostedApiClient are the public types, declared once
// in @crimsoncowlabs/el-dorado-plugin-api (the Plugin API surface a plugin builds against) and imported
// here rather than redeclared, so the real client below and the type a plugin's server entry
// sees can never drift apart.

/** Reads the License Key Setting (env, else the key saved on the Plugins page) fresh on
 * every call, never once at module scope or when a client is built, so a key saved, replaced
 * or cleared in Settings applies to the very next call with no restart (ADR-0010, eodgooch/OpenTerminal#179). */
function readLicenseKey(): string | null {
  return getSetting("ELDORADO_LICENSE_KEY") || null;
}

/** A short one-way fingerprint of the License Key, never the key itself, that scopes cache
 * entries to the key that fetched them. Replacing the key in Settings then starts from an
 * empty cache: nothing fetched with the old key is served under the new one, which the hosted
 * API may answer differently (another account, fewer entitlements). */
function keyFingerprint(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** Builds a hosted-API client for one plugin. `pluginId` scopes this client's cache keys
 * (and so its purge-on-401/403) to this plugin only; `baseUrl` is the plugin's own hosted
 * base URL (ADR-0008 says nothing about where a plugin's base URL is configured -- that's
 * left to the plugin's own server entry). `recordsStatus` is set for the one client a plugin
 * declared its `statusPath` on (Plugin API 1.1.0, eodgooch/OpenTerminal#180): only that client's answers become
 * the plugin's status, since a plugin's other clients may call other hosted APIs. */
export function createHostedApiClient(
  pluginId: string,
  baseUrl: string,
  { recordsStatus = false }: { recordsStatus?: boolean } = {}
): HostedApiClient {
  const call = hostedApiCaller(pluginId, baseUrl, recordsStatus);
  return {
    get: <T>(path: string) => call<T>(path, { useCache: true }),
    send: <T>(method: HostedApiWriteMethod, path: string, body?: unknown) =>
      call<T>(path, { useCache: false, write: { method, body } }),
  };
}

/**
 * A plugin's status on the Plugins page (Plugin API 1.1.0 `statusPath`, ADR-0010, eodgooch/OpenTerminal#180): what
 * its hosted API itself last answered for the current License Key, through the client that
 * declared the `statusPath` (a call answered from the cache changes nothing).
 * `active` is a 2xx, `not-included` a 401/403 ("not included in your license"), `unreachable`
 * no answer or a broken one, `rate-limited` a 429. `missing-key` means there is no License Key
 * to ask with, so no call is made: the core can't claim the hosted API said "not included" when
 * nothing was asked. `not-checked` means nothing has been asked yet with the current key (since
 * the server started, or since the key was replaced: an answer about another key says nothing
 * about this one). Like the client, this decides nothing; it only repeats the hosted API.
 */
export type HostedApiStatus =
  "active" | "not-included" | "unreachable" | "rate-limited" | "missing-key" | "not-checked";

type AnsweredStatus = Exclude<HostedApiStatus, "missing-key" | "not-checked">;

/** By plugin id: the status its hosted API last answered, and the fingerprint of the key it
 * answered. In memory only: after a restart every plugin is "not checked yet" again. */
const lastAnswers = new Map<string, { fingerprint: string; status: AnsweredStatus }>();

const STATUS_BY_FAILURE: Record<Exclude<HostedApiFailureReason, "missing-key">, AnsweredStatus> = {
  "invalid-key": "not-included",
  "rate-limited": "rate-limited",
  unreachable: "unreachable",
};

/** The status the Plugins page shows for a plugin right now (see HostedApiStatus). */
export function hostedApiStatus(pluginId: string): HostedApiStatus {
  const key = readLicenseKey();
  if (!key) return "missing-key";
  const last = lastAnswers.get(pluginId);
  return last && last.fingerprint === keyFingerprint(key) ? last.status : "not-checked";
}

/** The Check button: calls the plugin's `statusPath` through the proxy, never from the cache
 * (a cached 2xx could be hours older than a revocation), and returns the status it leaves. */
export async function checkHostedApiStatus(
  pluginId: string,
  baseUrl: string,
  statusPath: string
): Promise<HostedApiStatus> {
  await hostedApiCaller(pluginId, baseUrl, true)(statusPath, { useCache: false });
  return hostedApiStatus(pluginId);
}

/** What the hosted API itself answered: every outcome but `missing-key`, which never asks it.
 * `status` is the HTTP status, on a failure the hosted API answered (Plugin API 2.3.0, #39). */
type HostedApiAnswer<T> =
  | { ok: true; data: T; deprecated: boolean }
  | { ok: false; reason: Exclude<HostedApiFailureReason, "missing-key">; deprecated: boolean; status?: number };

/** By cache prefix (one per plugin): how many times that plugin's cache has been purged. A
 * read caches its answer only if no purge happened while it was in flight, since an answer
 * that started before a write or a 401/403 may predate it. Keyed by plugin, not client: a
 * plugin's `statusPath` client and its other clients share one cache prefix. */
const purgeGenerations = new Map<string, number>();

/** A write (`send`): its method, and its body, sent as JSON when there is one. */
type Write = { method: HostedApiWriteMethod; body: unknown };

/** One plugin's proxied call: attaches the key, uses the cache unless told not to, and, when
 * `recordsStatus`, records the hosted API's own answer as the plugin's status. Never throws. */
function hostedApiCaller(pluginId: string, baseUrl: string, recordsStatus: boolean) {
  const cachePrefix = `license-proxy:${pluginId}:`;
  const cacheKeyFor = (key: string, path: string) => `${cachePrefix}${keyFingerprint(key)}:${path}`;
  const generation = () => purgeGenerations.get(cachePrefix) ?? 0;
  const purge = () => {
    purgeGenerations.set(cachePrefix, generation() + 1);
    cacheDeletePrefix(cachePrefix);
  };

  return async function call<T>(
    path: string,
    { useCache, write }: { useCache: boolean; write?: Write }
  ): Promise<HostedApiResult<T>> {
    // Checked before the cache, not after: if the key has gone missing since an earlier
    // successful call cached a value, that cached value must stop being served too --
    // same "lose access immediately" requirement the 401/403 purge exists for below.
    const key = readLicenseKey();
    if (!key) return { ok: false, reason: "missing-key", deprecated: false };

    const cacheKey = cacheKeyFor(key, path);
    if (useCache) {
      const hit = cacheGet<{ data: T; deprecated: boolean }>(cacheKey);
      if (hit) return { ok: true, data: hit.data, deprecated: hit.deprecated };
    }

    let answer: HostedApiAnswer<T>;
    if (write) {
      answer = await askToWrite<T>(key, path, write);
      // Whatever came back, even a failure or a timeout (the hosted API may still have
      // applied it), a write may have changed what this plugin's cached reads say: drop them
      // all, so the next read asks again. Every key's entries go, not just this key's:
      // refetching is cheaper than reasoning about whose reads a write touched.
      purge();
    } else {
      answer = await ask<T>(key, path, cacheKey);
    }
    if (recordsStatus) {
      const status = answer.ok ? "active" : STATUS_BY_FAILURE[answer.reason];
      lastAnswers.set(pluginId, { fingerprint: keyFingerprint(key), status });
    }
    return answer;
  };

  /** Asks the hosted API for a read, and caches a 2xx under `cacheKey`. */
  async function ask<T>(key: string, path: string, cacheKey: string): Promise<HostedApiAnswer<T>> {
    const startedAt = generation();
    const res = await request(key, path, {});
    if (!(res instanceof Response)) return res;
    const deprecated = res.headers.has(DEPRECATION_HEADER);
    const failure = classifyFailure(res, deprecated);
    if (failure) return failure;

    let data: T;
    try {
      data = (await res.json()) as T;
    } catch {
      // A 2xx with an empty or non-JSON body -- a misconfigured hosted API, or a CDN/proxy
      // error page served with the wrong status. Same bucket as any other "this hosted API
      // didn't behave" failure, and just as important to catch here: this client's one
      // promise is that it never throws, and plugins/example/server.js's route (like any
      // plugin route) awaits this with no try/catch of its own, trusting that promise.
      return { ok: false, reason: "unreachable", deprecated, status: res.status };
    }
    // Purged while this read was in flight (a write, or a 401/403 on another path): its answer
    // may predate that, so it is returned but not cached.
    if (generation() === startedAt) cacheSet(cacheKey, { data, deprecated }, HOSTED_API_CACHE_TTL_MS);
    return { ok: true, data, deprecated };
  }

  /** Sends a write. Never cached. A 2xx with no body is `data: null` (a 204, say); one with a
   * body that isn't JSON is `unreachable`, the same as a read's. */
  async function askToWrite<T>(key: string, path: string, { method, body }: Write): Promise<HostedApiAnswer<T>> {
    let payload: string | undefined;
    try {
      payload = body === undefined ? undefined : JSON.stringify(body);
    } catch {
      // A body JSON can't carry (circular, a BigInt) is a bug in the plugin, but this client
      // never throws: it is a failed call that never reached the hosted API.
      return { ok: false, reason: "unreachable", deprecated: false };
    }
    const res = await request(key, path, {
      method,
      body: payload,
      headers: payload === undefined ? {} : { "Content-Type": "application/json" },
    });
    if (!(res instanceof Response)) return res;
    const deprecated = res.headers.has(DEPRECATION_HEADER);
    const failure = classifyFailure(res, deprecated);
    if (failure) return failure;

    let text: string;
    try {
      text = await res.text();
    } catch {
      return { ok: false, reason: "unreachable", deprecated, status: res.status };
    }
    if (text.trim() === "") return { ok: true, data: null as T, deprecated };
    try {
      return { ok: true, data: JSON.parse(text) as T, deprecated };
    } catch {
      return { ok: false, reason: "unreachable", deprecated, status: res.status };
    }
  }

  /** Makes the request with the key attached. No answer at all is `unreachable`. */
  async function request(
    key: string,
    path: string,
    init: { method?: string; body?: string; headers?: Record<string, string> }
  ): Promise<Response | HostedApiAnswer<never>> {
    try {
      return await fetch(`${baseUrl}${path}`, {
        method: init.method,
        body: init.body,
        headers: { ...init.headers, Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      // Network error, DNS failure, timeout, connection refused -- the hosted API never
      // answered at all. Never logs `err` here: it could embed the URL we just sent the
      // key to, and nothing about this failure needs it.
      return { ok: false, reason: "unreachable", deprecated: false };
    }
  }

  /** Classifies a non-2xx answer (null for a 2xx), purging the plugin's cache on a 401/403. */
  function classifyFailure(res: Response, deprecated: boolean): HostedApiAnswer<never> | null {
    const { status } = res;
    if (status === 401 || status === 403) {
      // A lapsed/revoked key: evict every path this client has ever cached for this
      // plugin, not just this one, so the whole plugin loses cached access at once.
      purge();
      return { ok: false, reason: "invalid-key", deprecated, status };
    }
    if (status === 429) return { ok: false, reason: "rate-limited", deprecated, status };
    if (!res.ok) return { ok: false, reason: "unreachable", deprecated, status };
    return null;
  }
}
