import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/webSession";
import { POST as createAccount } from "./account/route";
import { POST as passkeySignIn } from "./passkey-sign-in/route";
import { POST as passkeySignInOptions } from "./passkey-sign-in/options/route";
import { GET as passkeyStatus, POST as registerPasskey } from "./passkeys/route";
import { POST as passkeyRegistrationOptions } from "./passkeys/options/route";
import { DELETE as removePasskey, PATCH as renamePasskey } from "./passkeys/[id]/route";
import { GET as registeredPasskeys } from "./passkeys/registered/route";
import { POST as changePassword } from "./password/route";
import { POST as passwordConfirmationOptions } from "./password/options/route";
import { GET as sessionStatus } from "./session/route";
import { POST as signIn } from "./sign-in/route";
import { GET as signUpStatus, POST as signUp } from "./sign-up/route";
import { POST as signOut } from "./sign-out/route";
import { POST as signOutOthers } from "./sign-out-others/route";

// The web app's sign-in routes (#17): they talk to the API server's auth API with the
// API key, and keep the Web Session's id in an HttpOnly cookie. They are outside the gate.

const EXPIRES = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

/** A stand-in API server answering each auth API path with a fixed answer. */
function apiAnswering(answers: Record<string, Answer>) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const answer = answers[`${init?.method ?? "GET"} ${path}`] ?? { status: 404 };
    const body = answer.body === undefined ? null : JSON.stringify(answer.body);
    return new Response(answer.status === 204 ? null : body, { status: answer.status, headers: answer.headers });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /auth/sign-in", () => {
  it("sets an HttpOnly, SameSite=Lax session cookie for the right credentials", async () => {
    apiAnswering({
      "POST /api/auth/sessions": { status: 201, body: { session: { id: "new-session", expiresAt: EXPIRES } } },
    });

    const res = await signIn(post("http://localhost:3000/auth/sign-in", { username: "aaron", password: "right" }));

    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=new-session`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/Secure/i);
    expect(await res.text()).not.toContain("new-session");
  });

  it("marks the cookie Secure when served over HTTPS", async () => {
    apiAnswering({
      "POST /api/auth/sessions": { status: 201, body: { session: { id: "new-session", expiresAt: EXPIRES } } },
    });

    const direct = await signIn(post("https://eldorado.example/auth/sign-in", { username: "a", password: "b" }));
    const proxied = await signIn(
      post("http://localhost:3000/auth/sign-in", { username: "a", password: "b" }, { "x-forwarded-proto": "https" })
    );

    expect(direct.headers.get("set-cookie")).toMatch(/Secure/i);
    expect(proxied.headers.get("set-cookie")).toMatch(/Secure/i);
  });

  it("relays the one generic refusal and sets no cookie", async () => {
    apiAnswering({
      "POST /api/auth/sessions": { status: 401, body: { error: "Wrong username or password." } },
    });

    const res = await signIn(post("http://localhost:3000/auth/sign-in", { username: "aaron", password: "wrong" }));

    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Wrong username or password." });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("relays the rate limit with its Retry-After", async () => {
    apiAnswering({
      "POST /api/auth/sessions": {
        status: 429,
        body: { error: "Too many failed sign-ins." },
        headers: { "retry-after": "600" },
      },
    });

    const res = await signIn(post("http://localhost:3000/auth/sign-in", { username: "aaron", password: "x" }));

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("600");
  });
});

describe("POST /auth/account", () => {
  it("creates the account and signs straight in", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth": { status: 201, body: { session: { id: "first-session", expiresAt: EXPIRES } } },
    });

    const res = await createAccount(
      post("http://localhost:3000/auth/account", { username: "aaron", password: "correct horse battery" })
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=first-session`);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      username: "aaron",
      password: "correct horse battery",
    });
  });

  it("refuses a request from another site, or a body that isn't JSON, before asking the API server", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth": { status: 201, body: { session: { id: "first-session", expiresAt: EXPIRES } } },
    });
    const crossSite = post(
      "http://localhost:3000/auth/account",
      { username: "evil", password: "12345678" },
      { "sec-fetch-site": "cross-site" }
    );
    const textPlain = new NextRequest("http://localhost:3000/auth/account", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ username: "evil", password: "12345678" }),
    });

    expect((await createAccount(crossSite)).status).toBe(403);
    expect((await createAccount(textPlain)).status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to make the first User twice", async () => {
    apiAnswering({ "POST /api/auth": { status: 409, body: { error: "The account already exists." } } });

    const res = await createAccount(post("http://localhost:3000/auth/account", { username: "m", password: "12345678" }));

    expect(res.status).toBe(409);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("/auth/sign-up (#70)", () => {
  it("signs up with an invite and signs straight in", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth/sign-up": { status: 201, body: { session: { id: "new-user-session", expiresAt: EXPIRES } } },
    });

    const res = await signUp(
      post("http://localhost:3000/auth/sign-up", { username: "bea", password: "bea's password", invite: "tok" })
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=new-user-session`);
    expect(await res.text()).not.toContain("new-user-session");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ username: "bea", password: "bea's password", invite: "tok" });
  });

  it("passes on a refused invite with its message, and sets no cookie", async () => {
    apiAnswering({ "POST /api/auth/sign-up": { status: 410, body: { error: "This invite has expired." } } });

    const res = await signUp(post("http://localhost:3000/auth/sign-up", { username: "bea", password: "12345678", invite: "old" }));

    expect(res.status).toBe(410);
    expect(await res.json()).toEqual({ error: "This invite has expired." });
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a request from another site, or a body that isn't JSON, before asking the API server", async () => {
    const fetchMock = apiAnswering({});
    const crossSite = post(
      "http://localhost:3000/auth/sign-up",
      { username: "evil", password: "12345678", invite: "tok" },
      { "sec-fetch-site": "cross-site" }
    );
    const textPlain = new NextRequest("http://localhost:3000/auth/sign-up", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ username: "evil", password: "12345678", invite: "tok" }),
    });

    expect((await signUp(crossSite)).status).toBe(403);
    expect((await signUp(textPlain)).status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the API server whether the invite can be used", async () => {
    const fetchMock = apiAnswering({
      "GET /api/auth/sign-up": { status: 200, body: { signUpMode: "invite", invite: "valid" } },
    });

    const res = await signUpStatus(new NextRequest("http://localhost:3000/auth/sign-up?invite=a%2Bb"));

    expect(await res.json()).toEqual({ signUpMode: "invite", invite: "valid" });
    expect(new URL(String(fetchMock.mock.calls[0][0])).searchParams.get("invite")).toBe("a+b");
  });
});

describe("/auth/sign-up with Sign-up mode Open (#71)", () => {
  it("signs up with no invite, relaying the browser's X-Forwarded-For for the per-address limit", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth/sign-up": { status: 201, body: { session: { id: "open-session", expiresAt: EXPIRES } } },
    });

    const res = await signUp(
      post("http://localhost:3000/auth/sign-up", { username: "cy", password: "cy's password" }, { "x-forwarded-for": "203.0.113.7" })
    );

    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toContain(`${SESSION_COOKIE}=open-session`);
    const sent = fetchMock.mock.calls[0][1];
    expect(new Headers(sent?.headers).get("x-forwarded-for")).toBe("203.0.113.7");
    expect(JSON.parse(String(sent?.body))).toEqual({ username: "cy", password: "cy's password", invite: null });
  });

  it("relays the per-address limit with its Retry-After", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth/sign-up": { status: 429, body: { error: "Try again later." }, headers: { "retry-after": "1800" } },
    });

    const res = await signUp(post("http://localhost:3000/auth/sign-up", { username: "cy", password: "cy's password" }));

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("1800");
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has("x-forwarded-for")).toBe(false);
  });
});

describe("POST /auth/sign-out", () => {
  it("ends the session on the API server, clears the cookie and goes to sign-in", async () => {
    const fetchMock = apiAnswering({ "DELETE /api/auth/sessions/current": { status: 204 } });
    const req = new NextRequest("http://localhost:3000/auth/sign-out", {
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=old-session` },
    });

    const res = await signOut(req);

    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("http://localhost:3000/sign-in");
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("x-session-id")).toBe("old-session");
    expect(res.headers.get("set-cookie")).toMatch(new RegExp(`${SESSION_COOKIE}=;.*Max-Age=0`, "i"));
  });

  it("ignores a sign-out posted from another site, keeping the cookie", async () => {
    const fetchMock = apiAnswering({});
    const req = new NextRequest("http://localhost:3000/auth/sign-out", {
      method: "POST",
      headers: { "sec-fetch-site": "cross-site" },
    });

    const res = await signOut(req);

    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /auth/session", () => {
  it("says whether the cookie's session is live", async () => {
    apiAnswering({ "GET /api/auth/sessions/current": { status: 401, body: { error: "Not signed in." } } });
    const req = new NextRequest("http://localhost:3000/auth/session", {
      headers: { cookie: `${SESSION_COOKIE}=ended` },
    });

    const res = await sessionStatus(req);

    expect(await res.json()).toEqual({ signedIn: false });
  });

  it("names the signed-in username and role while the session is live (#52, #64)", async () => {
    apiAnswering({
      "GET /api/auth/sessions/current": { status: 200, body: { expiresAt: EXPIRES, username: "aaron", role: "admin" } },
    });
    const req = new NextRequest("http://localhost:3000/auth/session", {
      headers: { cookie: `${SESSION_COOKIE}=live` },
    });

    const res = await sessionStatus(req);

    expect(await res.json()).toEqual({ signedIn: true, username: "aaron", role: "admin" });
  });

  it("takes a session whose role isn't admin for a User's, who isn't an Admin (#64)", async () => {
    apiAnswering({
      "GET /api/auth/sessions/current": { status: 200, body: { expiresAt: EXPIRES, username: "bea" } },
    });
    const req = new NextRequest("http://localhost:3000/auth/session", {
      headers: { cookie: `${SESSION_COOKIE}=live` },
    });

    expect(await (await sessionStatus(req)).json()).toEqual({ signedIn: true, username: "bea", role: "user" });
  });
});

describe("passkeys (#18)", () => {
  it("relays whether passkeys can work here and whether one is registered", async () => {
    const status = { available: true, origin: "https://eldorado.tail1234.ts.net", registered: true };
    apiAnswering({ "GET /api/auth/passkeys": { status: 200, body: status } });

    const res = await passkeyStatus();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(status);
  });

  it("signs in with a passkey, setting the same session cookie as a password", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth/sessions/passkey": {
        status: 201,
        body: { session: { id: "passkey-session", expiresAt: EXPIRES } },
      },
    });
    const response = { id: "credential", response: { signature: "sig" } };

    const res = await passkeySignIn(post("https://eldorado.tail1234.ts.net/auth/passkey-sign-in", { response }));

    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${SESSION_COOKIE}=passkey-session`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(await res.text()).not.toContain("passkey-session");
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ response });
  });

  it("sets no cookie when the passkey is refused", async () => {
    apiAnswering({
      "POST /api/auth/sessions/passkey": { status: 401, body: { error: "That passkey wasn't accepted." } },
    });

    const res = await passkeySignIn(post("http://localhost:3000/auth/passkey-sign-in", { response: {} }));

    expect(res.status).toBe(401);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("relays the sign-in options", async () => {
    apiAnswering({
      "POST /api/auth/sessions/passkey/options": { status: 200, body: { challenge: "abc", rpId: "localhost" } },
    });

    const res = await passkeySignInOptions(post("http://localhost:3000/auth/passkey-sign-in/options", {}));

    expect(await res.json()).toEqual({ challenge: "abc", rpId: "localhost" });
  });

  it("registers a passkey with the cookie's session", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth/passkeys/options": { status: 200, body: { challenge: "abc" } },
      "POST /api/auth/passkeys": { status: 201, body: { registered: true } },
    });
    const cookie = { cookie: `${SESSION_COOKIE}=live-session` };

    const options = await passkeyRegistrationOptions(post("http://localhost:3000/auth/passkeys/options", {}, cookie));
    const registered = await registerPasskey(post("http://localhost:3000/auth/passkeys", { response: { id: "c" } }, cookie));

    expect(options.status).toBe(200);
    expect(registered.status).toBe(201);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get("x-session-id")).toBe("live-session");
    }
  });

  it("relays the API server's refusal to register without a session", async () => {
    apiAnswering({ "POST /api/auth/passkeys/options": { status: 401, body: { error: "Not signed in." } } });

    const res = await passkeyRegistrationOptions(post("http://localhost:3000/auth/passkeys/options", {}));

    expect(res.status).toBe(401);
  });

  it("refuses passkey posts from another site, or that aren't JSON, before asking the API server", async () => {
    const fetchMock = apiAnswering({});
    const crossSite = { "sec-fetch-site": "cross-site" };
    const textPlain = (url: string) =>
      new NextRequest(url, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });

    expect((await passkeySignIn(post("http://localhost:3000/auth/passkey-sign-in", {}, crossSite))).status).toBe(403);
    expect((await passkeySignInOptions(post("http://localhost:3000/auth/passkey-sign-in/options", {}, crossSite))).status).toBe(403);
    expect((await registerPasskey(post("http://localhost:3000/auth/passkeys", {}, crossSite))).status).toBe(403);
    expect((await passkeyRegistrationOptions(post("http://localhost:3000/auth/passkeys/options", {}, crossSite))).status).toBe(403);
    expect((await passkeySignIn(textPlain("http://localhost:3000/auth/passkey-sign-in"))).status).toBe(415);
    expect((await registerPasskey(textPlain("http://localhost:3000/auth/passkeys"))).status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("managing the sign-in from Settings (#19)", () => {
  const cookie = { cookie: `${SESSION_COOKIE}=live-session` };
  const params = (id: string) => ({ params: Promise.resolve({ id }) });
  const sentSession = (fetchMock: ReturnType<typeof apiAnswering>) =>
    fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get("x-session-id"));

  it("lists the registered passkeys for the cookie's session", async () => {
    const passkeys = [{ id: "c1", name: "Laptop", addedAt: EXPIRES, lastUsedAt: null }];
    const fetchMock = apiAnswering({
      "GET /api/auth/passkeys/registered": { status: 200, body: { passkeys } },
    });

    const res = await registeredPasskeys(
      new NextRequest("http://localhost:3000/auth/passkeys/registered", { headers: cookie })
    );

    expect(await res.json()).toEqual({ passkeys });
    expect(sentSession(fetchMock)).toEqual(["live-session"]);
  });

  it("renames and removes a passkey by its id, which is escaped into the API path", async () => {
    const fetchMock = apiAnswering({
      "PATCH /api/auth/passkeys/a%2Fb": { status: 204 },
      "DELETE /api/auth/passkeys/a%2Fb": { status: 204 },
    });

    const renamed = await renamePasskey(
      new NextRequest("http://localhost:3000/auth/passkeys/x", {
        method: "PATCH",
        headers: { "content-type": "application/json", ...cookie },
        body: JSON.stringify({ name: "Phone" }),
      }),
      params("a/b")
    );
    const removed = await removePasskey(
      new NextRequest("http://localhost:3000/auth/passkeys/x", { method: "DELETE", headers: cookie }),
      params("a/b")
    );

    expect(renamed.status).toBe(204);
    expect(removed.status).toBe(204);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ name: "Phone" });
    expect(sentSession(fetchMock)).toEqual(["live-session", "live-session"]);
  });

  it("changes the password with the current password or a passkey answer, and nothing else from the body", async () => {
    const fetchMock = apiAnswering({
      "POST /api/auth/password": { status: 204 },
      "POST /api/auth/password/options": { status: 200, body: { challenge: "abc" } },
    });

    const options = await passwordConfirmationOptions(post("http://localhost:3000/auth/password/options", {}, cookie));
    const res = await changePassword(
      post(
        "http://localhost:3000/auth/password",
        { newPassword: "a brand new password", passkey: { id: "c1" }, username: "mallory" },
        cookie
      )
    );

    expect(await options.json()).toEqual({ challenge: "abc" });
    expect(res.status).toBe(204);
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      newPassword: "a brand new password",
      passkey: { id: "c1" },
    });
    expect(sentSession(fetchMock)).toEqual(["live-session", "live-session"]);
  });

  it("relays a refused password change and its Retry-After", async () => {
    apiAnswering({
      "POST /api/auth/password": {
        status: 429,
        body: { error: "Too many failed sign-ins." },
        headers: { "retry-after": "600" },
      },
    });

    const res = await changePassword(
      post("http://localhost:3000/auth/password", { currentPassword: "x", newPassword: "a brand new password" }, cookie)
    );

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("600");
  });

  it("signs out every other session, keeping this browser's cookie", async () => {
    const fetchMock = apiAnswering({ "DELETE /api/auth/sessions/others": { status: 200, body: { ended: 2 } } });

    const res = await signOutOthers(post("http://localhost:3000/auth/sign-out-others", {}, cookie));

    expect(await res.json()).toEqual({ ended: 2 });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(sentSession(fetchMock)).toEqual(["live-session"]);
  });

  it("refuses each change posted from another site, or whose body isn't JSON, before asking the API server", async () => {
    const fetchMock = apiAnswering({});
    const crossSite = { ...cookie, "sec-fetch-site": "cross-site" };
    const textPlain = (url: string, method = "POST") =>
      new NextRequest(url, { method, headers: { "content-type": "text/plain", ...cookie }, body: "{}" });
    const passwordUrl = "http://localhost:3000/auth/password";
    const othersUrl = "http://localhost:3000/auth/sign-out-others";
    const passkeyUrl = "http://localhost:3000/auth/passkeys/c1";

    expect((await changePassword(post(passwordUrl, {}, crossSite))).status).toBe(403);
    expect((await changePassword(textPlain(passwordUrl))).status).toBe(415);
    expect((await passwordConfirmationOptions(post(`${passwordUrl}/options`, {}, crossSite))).status).toBe(403);
    expect((await signOutOthers(post(othersUrl, {}, crossSite))).status).toBe(403);
    expect((await signOutOthers(textPlain(othersUrl))).status).toBe(415);
    const patchCrossSite = new NextRequest(passkeyUrl, {
      method: "PATCH",
      headers: { "content-type": "application/json", ...crossSite },
      body: JSON.stringify({ name: "x" }),
    });
    expect((await renamePasskey(patchCrossSite, params("c1"))).status).toBe(403);
    expect((await renamePasskey(textPlain(passkeyUrl, "PATCH"), params("c1"))).status).toBe(415);
    const deleteCrossSite = new NextRequest(passkeyUrl, { method: "DELETE", headers: crossSite });
    expect((await removePasskey(deleteCrossSite, params("c1"))).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
