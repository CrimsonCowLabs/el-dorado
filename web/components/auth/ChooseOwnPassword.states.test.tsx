// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ChooseOwnPassword from "./ChooseOwnPassword";

// /change-password in the split-flap board look (#77): the form in the signed-out panel, its
// refusals in place as alerts, and Sign out in the panel's footer, with no class of the old
// terminal look left.

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OLD_LOOK = ".term-btn, .dim, .down, .underline, .amber";

function panel(): HTMLElement {
  const found = screen.getByRole("heading", { level: 1, name: "Choose your password" }).closest<HTMLElement>(".so-panel");
  if (!found) throw new Error("Choose your password is not the title of a .so-panel");
  return found;
}

function fill(current: string, next: string, repeat = next) {
  fireEvent.change(screen.getByLabelText("Temporary password"), { target: { value: current } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: next } });
  fireEvent.change(screen.getByLabelText("Repeat the new password"), { target: { value: repeat } });
  fireEvent.click(screen.getByRole("button", { name: "Set password and continue" }));
}

describe("ChooseOwnPassword in the board look", () => {
  it("shows the form in the panel, the temporary password focused, and Sign out in the footer", () => {
    const { container } = render(<ChooseOwnPassword onChanged={() => {}} />);
    expect(container.querySelector(OLD_LOOK)).toBeNull();
    expect(within(panel()).getByText(/temporary password an Admin gave you/).classList).toContain("so-intro");
    for (const label of ["Temporary password", "New password", "Repeat the new password"]) {
      expect(within(panel()).getByLabelText(label).closest("label")?.classList).toContain("so-field");
    }
    expect(document.activeElement).toBe(screen.getByLabelText("Temporary password"));
    expect(within(panel()).getByRole("button", { name: "Set password and continue" }).classList).toContain("so-btn-primary");
    const signOut = within(panel()).getByRole("button", { name: "Sign out" });
    expect(signOut.closest(".so-panel-foot")).not.toBeNull();
    expect(signOut.closest("form")?.getAttribute("action")).toBe("/auth/sign-out");
  });

  it("shows a refusal it makes before asking the server in place in the panel", () => {
    vi.stubGlobal("fetch", vi.fn());
    const { container } = render(<ChooseOwnPassword onChanged={() => {}} />);
    fill("temporary one", "my own password", "something else");
    expect(within(panel()).getByRole("alert").classList).toContain("so-error");
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it("shows the server's refusal in place in the panel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "That isn't your current password." }), { status: 403 }))
    );
    render(<ChooseOwnPassword onChanged={() => {}} />);
    fill("wrong one", "my own password");
    await waitFor(() => expect(within(panel()).getByRole("alert").textContent).toBe("That isn't your current password."));
    expect(within(panel()).getByRole("alert").classList).toContain("so-error");
  });
});
