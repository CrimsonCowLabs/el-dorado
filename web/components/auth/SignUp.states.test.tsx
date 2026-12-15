// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { signUpPage, type SignUpStatus } from "../../lib/signUp";
import { SignUpView } from "./SignUp";

// The sign-up page in the split-flap board look (#76): every state shows in place in the
// signed-out panel, under its SIGN UP heading, with its existing message as an alert, and the
// way back to the sign-in page in the panel's footer. No class of the old terminal look is left.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OLD_LOOK = ".term-btn, .dim, .down, .underline";

/** The panel: the section or form the SIGN UP heading titles. */
function panel(): HTMLElement {
  const found = screen.getByRole("heading", { level: 1, name: "SIGN UP" }).closest<HTMLElement>(".so-panel");
  if (!found) throw new Error("SIGN UP is not the title of a .so-panel");
  return found;
}

/** No old-look class, and "Sign in instead" in the panel's footer as an so-link. */
function expectBoardLookWithSignInFooter(container: HTMLElement) {
  expect(container.querySelector(OLD_LOOK)).toBeNull();
  const signIn = within(panel()).getByRole("link", { name: "Sign in instead" });
  expect(signIn.getAttribute("href")).toBe("/sign-in");
  expect(signIn.classList).toContain("so-link");
  expect(signIn.closest(".so-panel-foot")).not.toBeNull();
}

/** Fills in the sign-up form and sends it. */
function fill(password: string, repeat = password) {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: "ada" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.change(screen.getByLabelText("Repeat the password"), { target: { value: repeat } });
  fireEvent.click(screen.getByRole("button", { name: "Create account" }));
}

const refusals: [string, string | undefined, SignUpStatus | null][] = [
  ["an invite already used", "tok", { signUpMode: "invite", invite: "used" }],
  ["an expired invite", "tok", { signUpMode: "invite", invite: "expired" }],
  ["a revoked or unknown invite", "tok", { signUpMode: "invite", invite: "unknown" }],
  ["no invite while Sign-up mode is Invite", undefined, { signUpMode: "invite" }],
  ["the server full at its maximum number of Users", undefined, { signUpMode: "open", full: true }],
  ["Sign-up mode Closed", undefined, { signUpMode: "closed" }],
  ["the web app unable to check", undefined, null],
];

describe("SignUpView in the board look", () => {
  it.each(refusals)("shows %s in place in the panel, with no form", (_, invite, status) => {
    const page = signUpPage(invite, status);
    if (page.kind !== "refused") throw new Error("expected a refusal");
    const { container } = render(<SignUpView page={page} />);
    const alert = within(panel()).getByRole("alert");
    expect(alert.textContent).toBe(page.message);
    expect(alert.classList).toContain("so-error");
    expect(container.querySelector('input[type="password"]')).toBeNull();
    expectBoardLookWithSignInFooter(container);
  });

  it("says it is checking while it asks whether anyone may sign up", () => {
    const { container } = render(<SignUpView page={undefined} />);
    expect(within(panel()).getByRole("status").classList).toContain("so-intro");
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it.each([
    ["with an invite", { kind: "form", invite: "tok" } as const, /invited/],
    ["through Open Sign-up", { kind: "form" } as const, /Create an account on El Dorado/],
  ])("shows the form %s in the panel", (_, page, intro) => {
    const { container } = render(<SignUpView page={page} />);
    expect(within(panel()).getByText(intro).classList).toContain("so-intro");
    expect(within(panel()).getByRole("button", { name: "Create account" }).classList).toContain("so-btn-primary");
    expectBoardLookWithSignInFooter(container);
  });

  it("shows passwords that don't match in place, without asking the server", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<SignUpView page={{ kind: "form", invite: "tok" }} />);
    fill("a long password", "another one");
    expect(within(panel()).getByRole("alert").textContent).toBe("The passwords don't match.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // The API server's refusals when the form is sent (server/src/routes/signUp.ts).
  it.each([
    ["the sign-up limit", 429, "Too many accounts were tried from here recently. Try again later."],
    ["a Sign-up mode change", 409, "Sign-up changed on this server while your account was being made. Reload and try again."],
    ["Sign-up mode changed to Closed", 403, "Sign-up is closed on this server. Ask an Admin for an account."],
    ["the server full", 403, "This server has as many Users as its Admins allow, so no more can sign up. Ask an Admin for an account."],
    ["an invite revoked meanwhile", 410, "This invite link isn't valid: it may have been revoked. Ask an Admin for a new one."],
  ])("shows the server refusing for %s in place, with its message", async (_, status, error) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error }), { status })));
    const onSignedUp = vi.fn();
    render(<SignUpView page={{ kind: "form" }} onSignedUp={onSignedUp} />);
    fill("a long password");
    await waitFor(() => expect(within(panel()).getByRole("alert").textContent).toBe(error));
    expect(onSignedUp).not.toHaveBeenCalled();
  });
});
