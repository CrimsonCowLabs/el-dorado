// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ApiTokenSettings from "./ApiTokenSettings";
import type { ApiToken } from "../../lib/apiTokens";

// Settings › Profile's API Tokens (ADR-0021, #68): the signed-in User makes, lists and revokes their
// own tokens through /api/api-tokens; a new token's value is shown once. The API server is faked.

const script: ApiToken = {
  id: 1,
  name: "nightly export",
  scope: "read",
  createdAt: "2026-12-01T00:00:00Z",
  expiresAt: null,
  lastUsedAt: null,
};
const old: ApiToken = { ...script, id: 2, name: "old script", scope: "full", expiresAt: "2026-01-01T00:00:00Z", lastUsedAt: "2025-12-31T00:00:00Z" };

let tokens: ApiToken[];
let calls: Array<{ method: string; url: string; body?: unknown }>;

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  tokens = [script, old];
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/api/api-tokens" && method === "GET") return json(200, { tokens });
      if (url === "/api/api-tokens" && method === "POST") {
        const token: ApiToken = { id: 3, name: body.name, scope: body.scope, createdAt: "2026-12-14T00:00:00Z", expiresAt: null, lastUsedAt: null };
        tokens = [token, ...tokens];
        return json(201, { token, value: "eldo_secret-value" });
      }
      if (url === "/api/api-tokens/1" && method === "DELETE") {
        tokens = tokens.filter((t) => t.id !== 1);
        return new Response(null, { status: 204 });
      }
      return json(404, { error: "You have no such API Token." });
    })
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ApiTokenSettings />
    </QueryClientProvider>
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("API Tokens in Settings › Profile", () => {
  it("lists each token with its access, expiry and last use, never its value", async () => {
    const first = await screen.findByRole("listitem", { name: "nightly export" });
    expect(first.textContent).toContain("Read-only");
    expect(first.textContent).toContain("Never expires");
    expect(first.textContent).toContain("Never used");
    const second = screen.getByRole("listitem", { name: "old script" });
    expect(second.textContent).toContain("Full access");
    expect(second.textContent).toContain("Expired");
    expect(second.textContent).toContain("Last used");
  });

  it("makes a token and shows its value once", async () => {
    await screen.findByRole("listitem", { name: "nightly export" });
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: " backup " } });
    fireEvent.change(screen.getByLabelText("Access"), { target: { value: "full" } });
    fireEvent.change(screen.getByLabelText("Expires after"), { target: { value: "never" } });
    fireEvent.click(screen.getByRole("button", { name: "Make API Token" }));
    const value = (await screen.findByLabelText("New API Token")) as HTMLInputElement;
    expect(value.value).toBe("eldo_secret-value");
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "backup", scope: "full", expiresInDays: null });
    await screen.findByRole("listitem", { name: "backup" });

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("New API Token")).toBeNull();
    expect(document.body.textContent).not.toContain("eldo_secret-value");
  });

  it("asks for a name first", async () => {
    await screen.findByRole("listitem", { name: "nightly export" });
    fireEvent.click(screen.getByRole("button", { name: "Make API Token" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Name the token/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("revokes a token after asking", async () => {
    const item = await screen.findByRole("listitem", { name: "nightly export" });
    fireEvent.click(within(item).getByRole("button", { name: "Revoke" }));
    fireEvent.click(within(item).getByRole("button", { name: "Yes, revoke" }));
    await waitFor(() => expect(screen.queryByRole("listitem", { name: "nightly export" })).toBeNull());
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/api-tokens/1")).toBe(true);
    expect(screen.getByRole("status").textContent).toMatch(/Revoked/);
  });
});
