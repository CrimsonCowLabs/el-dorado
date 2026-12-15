import { describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import {
  CODEX_CLIENT_ID,
  createDeviceCodeSignIn,
  DEVICE_CODE_LIFETIME_MS,
  DEVICE_CODE_SETTINGS_URL,
  type DeviceCodeSignInDeps,
} from "./openaiCodexAuth.js";
import type { ProviderSignInTokens } from "./providerSignIn.js";

// The ChatGPT device-code sign-in (ADR-0014, eodgooch/OpenTerminal#237), against mocked OpenAI HTTP. The response
// shapes are the ones the spike (eodgooch/OpenTerminal#236) and the Codex CLI's device_code_auth.rs show.

/** A JWT-shaped ID token with the claims a ChatGPT sign-in carries. */
function fakeIdToken(claims: Record<string, unknown> = {}): string {
  const payload = {
    email: "trader@example.com",
    "https://api.openai.com/auth": { chatgpt_account_id: "acct-123", chatgpt_plan_type: "plus" },
    ...claims,
  };
  return `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature`;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const USER_CODE = { device_auth_id: "dev-auth-1", user_code: "ABCD-1234", interval: "5" };
const APPROVED = { authorization_code: "auth-code-1", code_challenge: "challenge", code_verifier: "verifier-1" };
const TOKENS = { id_token: fakeIdToken(), access_token: "access-1", refresh_token: "refresh-1" };

type Route = (url: string, init: RequestInit) => Response | Promise<Response>;

/** A flow whose clock moves only when it sleeps, and whose HTTP is `route`. */
function setup(route: Route) {
  let clock = 1_000_000;
  const saved: ProviderSignInTokens[] = [];
  const sleeps: number[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => route(String(input), init ?? {}));
  const deps: Partial<DeviceCodeSignInDeps> = {
    fetch: fetchMock as unknown as typeof fetch,
    now: () => clock,
    sleep: async (ms) => {
      await Promise.resolve();
      sleeps.push(ms);
      clock += ms;
    },
    save: (tokens) => saved.push(tokens),
  };
  const flow = createDeviceCodeSignIn(FIRST_ADMIN_ID, deps);
  const calls = (suffix: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(suffix));
  return { flow, saved, sleeps, calls };
}

/** Answers the usercode request, then `polls` in turn for each token poll, then the exchange. */
function openAi(polls: Array<() => Response>, exchange: () => Response = () => json(200, TOKENS)): Route {
  let poll = 0;
  return (url) => {
    if (url.endsWith("/deviceauth/usercode")) return json(200, USER_CODE);
    if (url.endsWith("/deviceauth/token")) return (polls[poll++] ?? polls[polls.length - 1])();
    if (url.endsWith("/oauth/token")) return exchange();
    throw new Error(`unexpected ${url}`);
  };
}

describe("ChatGPT device-code sign-in", () => {
  it("shows the code and the link while it waits, and nothing secret", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { flow, calls } = setup(async (url) => {
      if (url.endsWith("/usercode")) return json(200, USER_CODE);
      await gate;
      return json(403, {});
    });
    const view = await flow.start();
    expect(view).toEqual({
      state: "pending",
      userCode: "ABCD-1234",
      verificationUrl: "https://auth.openai.com/codex/device",
      expiresInSeconds: DEVICE_CODE_LIFETIME_MS / 1000,
    });
    expect(JSON.stringify(view)).not.toContain("dev-auth-1");
    expect(JSON.parse(String(calls("/usercode")[0][1]?.body))).toEqual({ client_id: CODEX_CLIENT_ID });
    flow.cancel();
    release();
    await flow.settled();
  });

  it("keeps polling while the code is pending (403/404), then exchanges the code and saves the sign-in", async () => {
    const { flow, saved, calls } = setup(
      openAi([() => json(403, {}), () => json(404, {}), () => json(200, APPROVED)])
    );
    await flow.start();
    await flow.settled();

    expect(calls("/deviceauth/token")).toHaveLength(3);
    expect(JSON.parse(String(calls("/deviceauth/token")[0][1]?.body))).toEqual({
      device_auth_id: "dev-auth-1",
      user_code: "ABCD-1234",
    });
    const exchange = new URLSearchParams(String(calls("/oauth/token")[0][1]?.body));
    expect(Object.fromEntries(exchange)).toEqual({
      grant_type: "authorization_code",
      code: "auth-code-1",
      redirect_uri: "https://auth.openai.com/deviceauth/callback",
      client_id: CODEX_CLIENT_ID,
      code_verifier: "verifier-1",
    });
    expect(saved).toEqual([
      { accessToken: "access-1", refreshToken: "refresh-1", idToken: TOKENS.id_token, accountId: "acct-123" },
    ]);
    expect(flow.view()).toEqual({ state: "idle" });
  });

  it("polls at the interval OpenAI asks for", async () => {
    const { flow, sleeps } = setup(openAi([() => json(403, {}), () => json(200, APPROVED)]));
    await flow.start();
    await flow.settled();
    expect(sleeps).toEqual([5000, 5000]);
  });

  it("keeps polling through a rate limit", async () => {
    const { flow, saved } = setup(openAi([() => json(429, {}), () => json(200, APPROVED)]));
    await flow.start();
    await flow.settled();
    expect(saved).toHaveLength(1);
  });

  it("keeps polling through a network failure or a 5xx", async () => {
    const { flow, saved } = setup(
      openAi([
        () => {
          throw new TypeError("fetch failed");
        },
        () => json(502, {}),
        () => json(200, APPROVED),
      ])
    );
    await flow.start();
    await flow.settled();
    expect(saved).toHaveLength(1);
  });

  it("says the code expired after 15 minutes, and stops polling", async () => {
    const { flow, saved, calls } = setup(openAi([() => json(403, {})]));
    await flow.start();
    await flow.settled();
    expect(flow.view()).toEqual({ state: "expired" });
    expect(saved).toEqual([]);
    // One poll per 5 s for 15 minutes, and none after.
    expect(calls("/deviceauth/token")).toHaveLength(DEVICE_CODE_LIFETIME_MS / 5000 - 1);
  });

  it("can start again after the code expired, with a new code", async () => {
    const { flow } = setup(openAi([() => json(403, {})]));
    await flow.start();
    await flow.settled();
    expect(flow.view().state).toBe("expired");
    const again = await flow.start();
    expect(again.state).toBe("pending");
    flow.cancel();
    await flow.settled();
  });

  it("stops polling when cancelled, and never saves", async () => {
    let polls = 0;
    let releasePoll!: () => void;
    const { flow, saved, calls } = setup(async (url) => {
      if (url.endsWith("/usercode")) return json(200, USER_CODE);
      if (url.endsWith("/deviceauth/token")) {
        polls++;
        await new Promise<void>((r) => (releasePoll = r));
        return json(200, APPROVED);
      }
      return json(200, TOKENS);
    });
    await flow.start();
    await vi.waitFor(() => expect(polls).toBe(1));
    flow.cancel();
    releasePoll();
    await flow.settled();
    expect(flow.view()).toEqual({ state: "idle" });
    expect(calls("/oauth/token")).toHaveLength(0);
    expect(saved).toEqual([]);
  });

  it("explains how to turn on device-code login when OpenAI answers the code request with 404", async () => {
    const { flow, calls } = setup((url) => (url.endsWith("/usercode") ? json(404, {}) : json(500, {})));
    const view = await flow.start();
    expect(view).toMatchObject({ state: "not-enabled", settingsUrl: DEVICE_CODE_SETTINGS_URL });
    if (view.state !== "not-enabled") throw new Error("unreachable");
    expect(view.message).toMatch(/Settings › Security/);
    expect(view.message).toMatch(/workspace admin/);
    expect(calls("/deviceauth/token")).toHaveLength(0);
  });

  it("explains how to turn on device-code login when a poll says it's disabled", async () => {
    const { flow, saved } = setup(
      openAi([() => json(400, { error: { code: "device_code_auth_disabled", message: "Device code authorization is disabled" } })])
    );
    await flow.start();
    await flow.settled();
    expect(flow.view().state).toBe("not-enabled");
    expect(saved).toEqual([]);
  });

  it("fails with a readable message, never the response body, on another error", async () => {
    const { flow } = setup(openAi([() => json(400, { error: { message: "secret-ish detail" } })]));
    await flow.start();
    await flow.settled();
    const view = flow.view();
    expect(view).toMatchObject({ state: "failed" });
    expect(JSON.stringify(view)).not.toContain("secret-ish");
  });

  it("fails when the exchange doesn't return every token, and saves nothing", async () => {
    const { flow, saved } = setup(openAi([() => json(200, APPROVED)], () => json(200, { access_token: "a" })));
    await flow.start();
    await flow.settled();
    expect(flow.view().state).toBe("failed");
    expect(saved).toEqual([]);
  });

  it("fails readably when auth.openai.com can't be reached for a code", async () => {
    const { flow } = setup(() => {
      throw new TypeError("fetch failed");
    });
    const view = await flow.start();
    expect(view).toMatchObject({ state: "failed", message: expect.stringMatching(/Couldn't reach/) });
  });

  it("starting again replaces the flow under way", async () => {
    let code = 0;
    const { flow } = setup(async (url) => {
      if (url.endsWith("/usercode")) return json(200, { ...USER_CODE, user_code: `CODE-${++code}` });
      return json(403, {});
    });
    await flow.start();
    const second = await flow.start();
    expect(second).toMatchObject({ state: "pending", userCode: "CODE-2" });
    flow.cancel();
    await flow.settled();
  });
});
