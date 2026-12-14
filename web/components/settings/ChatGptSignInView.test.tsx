import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ChatGptSignInView, { type ChatGptSignInViewProps } from "./ChatGptSignInView";
import type { ProviderSignInResponse } from "../../lib/providerSignIn";

// The Sign in with ChatGPT panel (ADR-0014, eodgooch/OpenTerminal#237), server-rendered to static markup like the
// other Settings component tests.

const noop = () => {};
const render = (data: ProviderSignInResponse | undefined, extra: Partial<ChatGptSignInViewProps> = {}) =>
  renderToStaticMarkup(
    <ChatGptSignInView
      data={data}
      secondsLeft={0}
      busy={false}
      copy={null}
      signedOut={false}
      onSignIn={noop}
      onCancel={noop}
      onSignOut={noop}
      onCopy={noop}
      {...extra}
    />
  );

const notSignedIn = { state: "not-signed-in" } as const;
const signedIn = { state: "signed-in", email: "trader@example.com", plan: "plus" } as const;
const idle = { state: "idle" } as const;

describe("ChatGptSignInView", () => {
  it("offers Sign in with ChatGPT when not signed in", () => {
    const html = render({ signIn: notSignedIn, deviceCode: idle });
    expect(html).toContain("Not signed in");
    expect(html).toContain("Sign in with ChatGPT");
    expect(html).not.toContain("Sign out");
  });

  it("shows the code in large type, a copy button, the link and the countdown while pending", () => {
    const html = render(
      {
        signIn: notSignedIn,
        deviceCode: { state: "pending", userCode: "ABCD-1234", verificationUrl: "https://auth.openai.com/codex/device", expiresInSeconds: 900 },
      },
      { secondsLeft: 872 }
    );
    expect(html).toMatch(/<code[^>]*text-2xl[^>]*>ABCD-1234<\/code>/);
    expect(html).toContain(">Copy<");
    expect(html).toContain('href="https://auth.openai.com/codex/device"');
    expect(html).toContain("auth.openai.com/codex/device</a>");
    expect(html).toContain("Expires in 14:32");
    expect(html).toContain(">Cancel<");
    expect(html).not.toContain("Sign in with ChatGPT<");
  });

  it("says the code was copied", () => {
    const html = render(
      { signIn: notSignedIn, deviceCode: { state: "pending", userCode: "A", verificationUrl: "https://x", expiresInSeconds: 1 } },
      { copy: { result: "copied" } }
    );
    expect(html).toContain(">Copied<");
  });

  // The effect that selects the code on failure needs a browser: renderToStaticMarkup doesn't
  // run effects, so this checks only the label and that the code stays select-all.
  it("says when the code couldn't be copied", () => {
    const html = render(
      { signIn: notSignedIn, deviceCode: { state: "pending", userCode: "A", verificationUrl: "https://x", expiresInSeconds: 1 } },
      { copy: { result: "failed" } }
    );
    expect(html).toContain(">Copy failed<");
    expect(html).not.toContain(">Copied<");
    expect(html).toMatch(/<code[^>]*select-all[^>]*>A<\/code>/);
  });

  it("shows who is signed in, and offers to sign in again or sign out, noting ChatGPT can end the session", () => {
    const html = render({ signIn: signedIn, deviceCode: idle });
    expect(html).toContain("Signed in as trader@example.com (Plus)");
    expect(html).toContain("Sign in again");
    expect(html).toContain("Sign out");
    expect(html).toContain("end the session from");
  });

  it("asks for a new sign-in once expired", () => {
    const html = render({ signIn: { state: "expired", email: "a@b.c", plan: "pro" }, deviceCode: idle });
    expect(html).toContain("Expired: sign in again");
    expect(html).toContain("Sign in again");
  });

  it("says an expired code expired, and offers to start again", () => {
    const html = render({ signIn: notSignedIn, deviceCode: { state: "expired" } });
    expect(html).toContain("The code expired");
    expect(html).toContain("Start again");
  });

  it("explains how to turn on device-code login, with a link", () => {
    const html = render({
      signIn: notSignedIn,
      deviceCode: {
        state: "not-enabled",
        message: "Device code sign-in isn't enabled. Ask your workspace admin.",
        settingsUrl: "https://chatgpt.com/#settings/Security",
      },
    });
    expect(html).toContain("isn&#x27;t enabled");
    expect(html).toContain('href="https://chatgpt.com/#settings/Security"');
    expect(html).toContain("Start again");
  });

  it("notes after signing out that the session can also be ended from ChatGPT", () => {
    const html = render({ signIn: notSignedIn, deviceCode: idle }, { signedOut: true });
    expect(html).toContain("Signed out of El Dorado.");
    expect(html).toContain("end the session from");
  });

  it("says it uses the plan's Codex allowance, needs device code login and relies on an unofficial endpoint (eodgooch/OpenTerminal#242)", () => {
    const html = render({ signIn: notSignedIn, deviceCode: idle });
    expect(html).toContain("Codex allowance");
    expect(html).toContain("Needs device code login turned on");
    expect(html).toContain("unofficial OpenAI endpoint");
    expect(html).toContain("Fallback Provider");
  });

  it("keeps its buttons from submitting the Settings form", () => {
    const html = render({ signIn: signedIn, deviceCode: idle });
    expect(html.match(/<button/g)?.length).toBe(html.match(/<button type="button"/g)?.length);
  });
});
