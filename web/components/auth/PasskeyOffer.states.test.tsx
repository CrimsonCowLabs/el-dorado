// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { PasskeyOfferView } from "./PasskeyOffer";

// The passkey offer in the split-flap board look (#77): each state shows in place in the
// signed-out panel, under its heading, with the passkey's refusal as an alert, and no class of
// the old terminal look is left.

afterEach(cleanup);

const OLD_LOOK = ".term-btn, .dim, .down, .underline, .amber";
const TITLE = "SETUP · ADD A PASSKEY";

/** The panel the offer's heading titles. */
function panel(title = TITLE): HTMLElement {
  const found = screen.getByRole("heading", { level: 1, name: title }).closest<HTMLElement>(".so-panel");
  if (!found) throw new Error(`${title} is not the title of a .so-panel`);
  return found;
}

describe("PasskeyOfferView in the board look", () => {
  it("says it is checking while it asks whether a passkey can work here", () => {
    const { container } = render(<PasskeyOfferView choice={undefined} />);
    expect(within(panel()).getByRole("status").classList).toContain("so-intro");
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it("offers to register a passkey as the focused primary action, with Skip for now", () => {
    const { container } = render(<PasskeyOfferView choice={{ usable: true }} />);
    const register = within(panel()).getByRole("button", { name: "Register a passkey" });
    expect(register.classList).toContain("so-btn-primary");
    expect(document.activeElement).toBe(register);
    expect(within(panel()).getByRole("button", { name: "Skip for now" }).classList).toContain("so-btn");
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it("shows the passkey's refusal in place in the panel", () => {
    const { container } = render(<PasskeyOfferView choice={{ usable: true }} error="The passkey was cancelled." />);
    const alert = within(panel()).getByRole("alert");
    expect(alert.textContent).toBe("The passkey was cancelled.");
    expect(alert.classList).toContain("so-error");
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it("while it waits for the passkey, says so and lets neither button be pressed again", () => {
    render(<PasskeyOfferView choice={{ usable: true }} busy />);
    const buttons = within(panel()).getAllByRole<HTMLButtonElement>("button");
    expect(buttons.map((b) => b.textContent)).toContain("Waiting for your passkey…");
    for (const b of buttons) expect(b.disabled).toBe(true);
  });

  it("says why no passkey can work here and goes on with Continue, focused", () => {
    const reason = "Passkeys need HTTPS (or localhost), and this page came over plain HTTP.";
    const { container } = render(<PasskeyOfferView choice={{ usable: false, reason }} />);
    expect(within(panel()).getByText(reason, { exact: false }).classList).toContain("so-note");
    const go = within(panel()).getByRole("button", { name: "Continue" });
    expect(go.classList).toContain("so-btn-primary");
    expect(document.activeElement).toBe(go);
    expect(container.querySelector(OLD_LOOK)).toBeNull();
  });

  it.each([
    ["a passkey can work", { usable: true } as const],
    ["no passkey can work", { usable: false, reason: "No passkeys here." } as const],
  ])("never says \"account\" alone when %s (CONTEXT.md)", (_, choice) => {
    render(<PasskeyOfferView choice={choice} title="SIGN UP · ADD A PASSKEY" />);
    expect(panel("SIGN UP · ADD A PASSKEY").textContent).not.toMatch(/account/i);
  });
});
