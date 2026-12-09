import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignInView } from "./SignIn";

// The sign-in page (#18), server-rendered to static markup: passkey first when one can work,
// else the password form with the reason.

describe("SignInView", () => {
  it("leads with the passkey, with the password as the fallback", () => {
    const html = renderToStaticMarkup(<SignInView choice={{ usable: true }} usePassword={false} />);
    expect(html).toContain("Sign in with passkey");
    expect(html).toContain("Use password instead");
    expect(html).not.toContain('type="password"');
  });

  it("shows the password form, with a way back to the passkey, after 'Use password instead'", () => {
    const html = renderToStaticMarkup(<SignInView choice={{ usable: true }} usePassword />);
    expect(html).toContain('type="password"');
    expect(html).toContain("Use a passkey instead");
    expect(html).not.toContain("Sign in with passkey");
  });

  it("goes straight to the password form, says why, and shows no passkey button when one can't work", () => {
    const reason = "Passkeys need HTTPS (or localhost), and this page came over plain HTTP.";
    const html = renderToStaticMarkup(<SignInView choice={{ usable: false, reason }} usePassword={false} />);
    expect(html).toContain('type="password"');
    expect(html).toContain(reason);
    expect(html).not.toMatch(/passkey instead|Sign in with passkey/);
  });
});
