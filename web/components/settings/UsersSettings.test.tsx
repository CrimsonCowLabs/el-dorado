// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import UsersPanel, { SignUpPanel } from "./UsersSettings";
import type { Invite, UserAccount } from "../../lib/users";

// Settings › Users (ADR-0021, #67): an Admin sees every User and adds, promotes, disables, resets
// and deletes them through /api/users. The API server is faked here: it answers as the real one
// does, including its refusals, whose messages the page shows.

const ann: UserAccount = { id: 1, username: "Ann", role: "admin", disabled: false, mustChangePassword: false, createdAt: "2026-12-01T00:00:00Z" };
const bea: UserAccount = { id: 2, username: "Bea", role: "user", disabled: false, mustChangePassword: true, createdAt: "2026-12-02T00:00:00Z" };

let users: UserAccount[];
let signUpMode: "closed" | "invite" | "open";
let maxUsers: number | null;
let invites: Invite[];
let calls: Array<{ method: string; url: string; body?: unknown }>;

const json = (status: number, body: unknown) =>
  new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  users = [ann, bea];
  signUpMode = "closed";
  maxUsers = null;
  invites = [];
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/auth/session") return json(200, { signedIn: true, username: "ann", role: "admin" });
      if (url === "/api/users" && method === "GET") return json(200, { users, signUpMode, maxUsers: { value: maxUsers, editable: true } });
      if (url === "/api/settings" && method === "PUT") {
        if ("SIGN_UP_MODE" in body) signUpMode = body.SIGN_UP_MODE;
        if ("MAX_USERS" in body) maxUsers = body.MAX_USERS === null ? null : Number(body.MAX_USERS);
        return json(200, { settings: [] });
      }
      if (url === "/api/users/invites" && method === "GET") return json(200, { invites });
      if (url === "/api/users/invites" && method === "POST") {
        const invite: Invite = {
          id: invites.length + 1,
          createdBy: "Ann",
          createdAt: "2026-12-14T12:00:00.000Z",
          expiresAt: "2026-12-21T12:00:00.000Z",
          status: "pending",
          usedBy: null,
        };
        invites = [invite, ...invites];
        return json(201, { invite, token: "the-token" });
      }
      if (url.startsWith("/api/users/invites/") && method === "DELETE") {
        invites = invites.filter((i) => `/api/users/invites/${i.id}` !== url);
        return new Response(null, { status: 204 });
      }
      if (url === "/api/users" && method === "POST") {
        const added = { ...bea, id: 3, username: body.username, role: body.role };
        users = [...users, added];
        return json(201, { user: added });
      }
      if (url === "/api/users/1" && method === "PATCH") return json(409, { error: "The last Admin can't be demoted, disabled or deleted." });
      if (url === "/api/users/2" && method === "PATCH") {
        users = users.map((u) => (u.id === 2 ? { ...u, ...body } : u));
        return json(200, { user: users[1] });
      }
      if (url === "/api/users/2/password") return new Response(null, { status: 204 });
      if (url.startsWith("/api/users/2?confirm=")) {
        users = users.filter((u) => u.id !== 2);
        return new Response(null, { status: 204 });
      }
      return json(404, { error: "no" });
    })
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <UsersPanel />
      <SignUpPanel />
    </QueryClientProvider>
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = async (name: string) => within(await screen.findByRole("listitem", { name }));

describe("the Users and Sign-up panels", () => {
  // #86: the board look, and DESIGN.md's One Amber Face rule.
  it("draws User actions as steel buttons, with Add User the Users panel's one amber button", async () => {
    const beaRow = await row("Bea");
    for (const name of ["Make Admin", "Disable", "Reset password", "Delete"]) {
      expect(beaRow.getByRole("button", { name }).className).toBe("so-btn settings-btn-small");
    }
    expect(screen.getByRole("button", { name: "Add User" }).className).toContain("so-btn-primary");
    expect(document.querySelectorAll(".so-btn-primary")).toHaveLength(1);
    expect(document.querySelector(".term-btn")).toBeNull();
  });

  // ADR-0021: an Admin manages accounts, never reads another User's data.
  it("shows each User's name, role and status, and nothing of their data", async () => {
    await row("Bea");
    expect(screen.getByRole("listitem", { name: "Bea" }).textContent).not.toMatch(/Portfolio|Transaction|Memory|Audit/);
    expect(calls.every((c) => c.url.startsWith("/api/users") || c.url === "/auth/session")).toBe(true);
  });

  it("lists every User with their role and status, marks the signed-in one, and says Sign-up is Closed", async () => {
    const annRow = await row("Ann");
    expect(annRow.getByText("(you)")).toBeTruthy();
    expect(annRow.getByText(/Admin/, { selector: ".settings-field-note" })).toBeTruthy();
    // An Admin can't disable or delete themselves.
    expect(annRow.queryByRole("button", { name: "Disable" })).toBeNull();
    expect(annRow.queryByRole("button", { name: "Delete" })).toBeNull();
    const beaRow = await row("Bea");
    expect(beaRow.getByText("· User · Temporary password")).toBeTruthy();
    expect(screen.getByText(/^Closed:/)).toBeTruthy();
  });

  it("adds a User with a temporary password, as an Admin when ticked", async () => {
    await row("Ann");
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: " Cy " } });
    fireEvent.change(screen.getByLabelText("Temporary password"), { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: "Add User" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/at least 8/);

    fireEvent.change(screen.getByLabelText("Temporary password"), { target: { value: "a temporary one" } });
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Add User" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/Added Cy/);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ username: "Cy", password: "a temporary one", role: "admin" });
    await row("Cy");
  });

  it("shows the API server's refusal, such as demoting the last Admin", async () => {
    fireEvent.click((await row("Ann")).getByRole("button", { name: "Remove Admin" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/last Admin/);
  });

  it("promotes and disables a User", async () => {
    fireEvent.click((await row("Bea")).getByRole("button", { name: "Make Admin" }));
    await waitFor(async () => expect((await row("Bea")).getByRole("button", { name: "Remove Admin" })).toBeTruthy());
    fireEvent.click((await row("Bea")).getByRole("button", { name: "Disable" }));
    await waitFor(async () => expect((await row("Bea")).getByRole("button", { name: "Enable" })).toBeTruthy());
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ role: "admin" }, { disabled: true }]);
  });

  it("resets a User's password to a temporary one", async () => {
    const beaRow = await row("Bea");
    fireEvent.click(beaRow.getByRole("button", { name: "Reset password" }));
    fireEvent.change(beaRow.getByLabelText(/New temporary password for Bea/), { target: { value: "another temporary" } });
    fireEvent.click(beaRow.getByRole("button", { name: "Set temporary password" }));
    expect((await screen.findByRole("status")).textContent).toMatch(/new temporary password/);
    expect(calls.find((c) => c.url === "/api/users/2/password")?.body).toEqual({ password: "another temporary" });
  });

  it("deletes a User only once their username is typed", async () => {
    const beaRow = await row("Bea");
    fireEvent.click(beaRow.getByRole("button", { name: "Delete" }));
    const confirm = beaRow.getByRole("button", { name: "Delete Bea" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(beaRow.getByLabelText(/Type Bea to delete them/), { target: { value: "bea" } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(beaRow.getByLabelText(/Type Bea to delete them/), { target: { value: "Bea" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    expect((await screen.findByRole("status")).textContent).toMatch(/Bea and all their data were deleted/);
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/users/2?confirm=Bea")).toBe(true);
    await waitFor(() => expect(screen.queryByRole("listitem", { name: "Bea" })).toBeNull());
  });

  // #70
  it("sets Sign-up to Invite, makes an invite link shown once, and revokes it", async () => {
    await row("Ann");
    expect(screen.queryByRole("button", { name: "Make an invite link" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Sign-up mode"), { target: { value: "invite" } });
    expect(await screen.findByText(/^Invite:/)).toBeTruthy();
    expect(calls.find((c) => c.url === "/api/settings")?.body).toEqual({ SIGN_UP_MODE: "invite" });

    fireEvent.click(await screen.findByRole("button", { name: "Make an invite link" }));
    const link = (await screen.findByLabelText("Invite link")) as HTMLInputElement;
    expect(link.value).toBe(`${window.location.origin}/sign-up?invite=the-token`);
    const list = within(await screen.findByRole("list", { name: "Invites" }));
    expect(list.getByText(/Unused · expires 2026-12-21/)).toBeTruthy();

    fireEvent.click(list.getByRole("button", { name: "Revoke" }));
    expect((await screen.findByText(/invite was revoked/)).textContent).toMatch(/no longer works/);
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/users/invites/1")).toBe(true);
    await waitFor(() => expect(screen.queryByRole("list", { name: "Invites" })).toBeNull());
  });

  // #71
  it("sets Sign-up to Open, warns that every User shares the market-data quotas, and sets a maximum number of Users", async () => {
    await row("Ann");
    expect(screen.queryByText(/market-data quotas/)).toBeNull();
    expect(screen.queryByLabelText("Maximum number of Users")).toBeNull();
    fireEvent.change(screen.getByLabelText("Sign-up mode"), { target: { value: "open" } });
    expect(await screen.findByText(/^Open:/)).toBeTruthy();
    expect(calls.find((c) => c.url === "/api/settings")?.body).toEqual({ SIGN_UP_MODE: "open" });
    expect(screen.getByRole("note").textContent).toMatch(/Every User shares this server's market-data quotas/);

    const max = (await screen.findByLabelText("Maximum number of Users")) as HTMLInputElement;
    expect(max.value).toBe("");
    fireEvent.change(max, { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/whole number above 0/);
    expect(calls.some((c) => c.body !== undefined && "MAX_USERS" in (c.body as object))).toBe(false);

    fireEvent.change(max, { target: { value: "25" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("✓ Sign-up stops once there are 25 Users.")).toBeTruthy();
    expect(calls.filter((c) => c.url === "/api/settings").at(-1)?.body).toEqual({ MAX_USERS: "25" });
    await waitFor(() => expect((screen.getByLabelText("Maximum number of Users") as HTMLInputElement).value).toBe("25"));

    fireEvent.change(screen.getByLabelText("Maximum number of Users"), { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("✓ There is no maximum number of Users.")).toBeTruthy();
    expect(calls.filter((c) => c.url === "/api/settings").at(-1)?.body).toEqual({ MAX_USERS: null });
  });
});
