// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import SetupFirstUser from "./SetupFirstUser";

// /setup, the Setup Wizard's first step (#17, #77): it creates the first User, an Admin, in the
// split-flap board look, with an intro that is true since ADR-0021, in CONTEXT.md's terms, and
// its refusals in place in the panel.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OLD_LOOK = ".term-btn, .dim, .down, .underline, .amber";
const TITLE = "SETUP · CREATE THE FIRST USER";

function panel(title = TITLE): HTMLElement {
  const found = screen.getByRole("heading", { level: 1, name: title }).closest<HTMLElement>(".so-panel");
  if (!found) throw new Error(`${title} is not the title of a .so-panel`);
  return found;
}

function fill(password: string, repeat = password) {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Repeat the password"), { target: { value: repeat } });
  fireEvent.click(screen.getByRole("button", { name: "Create the first User" }));
}

describe("SetupFirstUser", () => {
  it("says it creates the first User, an Admin, to do first, and how a forgotten password is reset", () => {
    const { container } = render(<SetupFirstUser />);
    const intro = container.querySelector(".so-intro")?.textContent ?? "";
    expect(intro).toMatch(/first User/);
    expect(intro).toMatch(/Admin/);
    expect(intro).toMatch(/anyone who can reach this page/i);
    expect(intro).toMatch(/do this first/);
    expect(intro).toContain("npm run reset-password");
    expect(intro).not.toMatch(/only one account/i);
    // CONTEXT.md: never "account" alone.
    expect(panel().textContent).not.toMatch(/account/i);
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it("asks for the password twice and shows a mismatch in place, without asking the server", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SetupFirstUser />);
    fill("a long password", "another one");
    const alert = within(panel()).getByRole("alert");
    expect(alert.textContent).toBe("The passwords don't match.");
    expect(alert.classList).toContain("so-error");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in place", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "A User already exists." }), { status: 409 })));
    render(<SetupFirstUser />);
    fill("a long password");
    await waitFor(() => expect(within(panel()).getByRole("alert").textContent).toBe("A User already exists."));
  });

  it("creates the first User at /auth/account, then offers a passkey", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === "/auth/account" ? new Response(null, { status: 204 }) : new Response("{}", { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<SetupFirstUser />);
    fill("a long password");
    await screen.findByRole("heading", { level: 1, name: "SETUP · ADD A PASSKEY" });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/auth/account");
  });
});
