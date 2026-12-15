import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignInLoading, SignInView } from "./SignIn";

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

  // #71: Create account appears only while Sign-up mode is Open, with room for another User.
  it("offers Create account, beside the passkey or the password form, only when sign-up is open", () => {
    const views = [
      { usable: true, usePassword: false },
      { usable: true, usePassword: true },
      { usable: false, usePassword: false },
    ] as const;
    for (const { usable, usePassword } of views) {
      const choice = usable ? { usable: true as const } : { usable: false as const, reason: "No passkey yet." };
      const open = renderToStaticMarkup(<SignInView choice={choice} usePassword={usePassword} canSignUp />);
      expect(open).toContain("Create account");
      expect(open).toContain('href="/sign-up"');
      const shut = renderToStaticMarkup(<SignInView choice={choice} usePassword={usePassword} />);
      expect(shut).not.toContain("Create account");
      expect(shut).not.toContain('href="/sign-up"');
    }
  });

  // ADR-0018 (#53): the sign-in page doubles as the landing page.
  describe("the welcome beside the form", () => {
    const states = {
      passkey: <SignInView choice={{ usable: true }} usePassword={false} />,
      password: <SignInView choice={{ usable: true }} usePassword />,
      "no passkey": <SignInView choice={{ usable: false, reason: "No passkey yet." }} usePassword={false} />,
      loading: <SignInLoading />,
    };

    for (const [name, view] of Object.entries(states)) {
      it(`shows the branded welcome with the ${name} form`, () => {
        const html = renderToStaticMarkup(view);
        expect(html).toContain("EL DORADO");
        expect(html).toContain("free, public market data");
      });

      it(`puts the ${name} form first and hides the welcome on narrow screens`, () => {
        const html = renderToStaticMarkup(view);
        expect(html.indexOf("SIGN IN")).toBeLessThan(html.indexOf("EL DORADO"));
        const welcomeClasses = html.match(/<section aria-label="Welcome" class="([^"]*)"/)?.[1].split(" ");
        expect(welcomeClasses).toContain("hidden");
        expect(welcomeClasses).toContain("min-[800px]:flex");
      });
    }
  });
});
