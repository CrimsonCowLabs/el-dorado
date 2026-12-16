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

  // #74: a refusal shows in place in the panel, under the button, never as a toast.
  it("shows a refused passkey in place in the panel, as an alert", () => {
    const html = renderToStaticMarkup(
      <SignInView choice={{ usable: true }} usePassword={false} error="That passkey wasn't accepted." />
    );
    expect(html).toMatch(/<p class="so-error" role="alert">That passkey wasn(&#x27;|')t accepted\.<\/p>/);
    expect(html.indexOf("Sign in with passkey")).toBeLessThan(html.indexOf("so-error"));
  });

  it("says it is waiting while the passkey prompt is open, and can't be pressed twice", () => {
    const html = renderToStaticMarkup(<SignInView choice={{ usable: true }} usePassword={false} busy />);
    expect(html).toContain("Waiting for your passkey…");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Waiting for your passkey…/);
  });

  // ADR-0018 (#53): the sign-in page doubles as the landing page. #74: the wordmark, one line of
  // welcome and the session board, in the split-flap board look.
  describe("the welcome beside the form", () => {
    const states = {
      passkey: <SignInView choice={{ usable: true }} usePassword={false} />,
      password: <SignInView choice={{ usable: true }} usePassword />,
      "no passkey": <SignInView choice={{ usable: false, reason: "No passkey yet." }} usePassword={false} />,
      loading: <SignInLoading />,
    };

    for (const [name, view] of Object.entries(states)) {
      it(`shows the wordmark, one line of welcome and the session board with the ${name} form`, () => {
        const html = renderToStaticMarkup(view);
        expect(html).toContain('<p class="so-wordmark">');
        expect(html).toContain("El Dorado");
        expect(html.match(/<p class="so-welcome-line">/g)).toHaveLength(1);
        expect(html).toContain("free, public market data");
        expect(html).toContain('<section class="so-board" aria-label="Market Sessions"');
        expect(html.match(/<th scope="row">/g)).toHaveLength(4);
      });

      it(`puts the ${name} form first in the markup, with the welcome shown at every width`, () => {
        const html = renderToStaticMarkup(view);
        expect(html.indexOf("SIGN IN")).toBeLessThan(html.indexOf('aria-label="Welcome"'));
        const welcomeClasses = html.match(/<section aria-label="Welcome" class="([^"]*)"/)?.[1].split(" ");
        expect(welcomeClasses).toEqual(["so-welcome"]);
        // The server's render states no session: the browser reads its own clock once mounted.
        expect(html).toContain('aria-busy="true"');
        expect(html).not.toMatch(/OPEN|NEXT|CLOSED/);
      });
    }
  });

  // #75: the wordmark flips in on load, without holding up the passkey button.
  it("flips the wordmark in on load while the passkey button is ready to press", () => {
    const html = renderToStaticMarkup(<SignInView choice={{ usable: true }} usePassword={false} />);
    const wordmark = html.match(/<p class="so-wordmark">.*?<\/p>/)?.[0] ?? "";
    expect(wordmark).toContain('<span class="sr-only">El Dorado</span>');
    expect(wordmark.match(/data-flip=""/g)).toHaveLength(8);
    expect(html).toMatch(/<button type="button" class="so-btn so-btn-primary so-btn-wide" autofocus="">Sign in with passkey<\/button>/);
  });

  // #74, #82: the signed-out screen's root opts into the board world and scopes its own shell,
  // so a page without that root keeps globals.css's look.
  it("draws inside the .board-world and .signed-out scopes", () => {
    const html = renderToStaticMarkup(<SignInView choice={{ usable: true }} usePassword={false} />);
    expect(html.startsWith('<div class="board-world signed-out">')).toBe(true);
  });
});
