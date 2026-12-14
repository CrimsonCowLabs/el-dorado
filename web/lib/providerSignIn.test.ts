import { describe, expect, it } from "vitest";
import { describeSignIn, formatCountdown, isWaitingForApproval, secondsLeft } from "./providerSignIn";
import { FALLBACK_LLM_PROVIDER_CHOICES, LLM_PROVIDER_CHOICES, settingsFieldsFor, signsIn } from "./settingsForm";
import { buildConnectionTestRequest, canTestConnection } from "./connectionTest";
import { stepFields } from "./setupWizard";

// Sign in with ChatGPT for the OpenAI Codex LLM Provider (ADR-0014, eodgooch/OpenTerminal#237).

describe("describeSignIn", () => {
  it("names the account and its plan", () => {
    expect(describeSignIn({ state: "signed-in", email: "trader@example.com", plan: "plus" })).toBe(
      "Signed in as trader@example.com (Plus)"
    );
  });

  it("still reads well without an email or plan", () => {
    expect(describeSignIn({ state: "signed-in", email: null, plan: null })).toBe("Signed in as your ChatGPT account");
  });

  it("asks for a new sign-in once expired, and says when there is none", () => {
    expect(describeSignIn({ state: "expired", email: "a@b.c", plan: "pro" })).toBe("Expired: sign in again");
    expect(describeSignIn({ state: "not-signed-in" })).toBe("Not signed in");
  });
});

describe("the countdown", () => {
  it("shows minutes and seconds", () => {
    expect(formatCountdown(900)).toBe("15:00");
    expect(formatCountdown(61)).toBe("1:01");
    expect(formatCountdown(-3)).toBe("0:00");
  });

  it("counts down from when the server's answer arrived", () => {
    expect(secondsLeft(900, 0)).toBe(900);
    expect(secondsLeft(900, 2500)).toBe(898);
    expect(secondsLeft(10, 60_000)).toBe(0);
  });
});

describe("isWaitingForApproval", () => {
  it("is true only while a code is pending", () => {
    const signIn = { state: "not-signed-in" } as const;
    expect(
      isWaitingForApproval({
        signIn,
        deviceCode: { state: "pending", userCode: "A", verificationUrl: "u", expiresInSeconds: 1 },
      })
    ).toBe(true);
    expect(isWaitingForApproval({ signIn, deviceCode: { state: "expired" } })).toBe(false);
    expect(isWaitingForApproval(undefined)).toBe(false);
  });
});

describe("OpenAI Codex as an LLM Provider choice", () => {
  it("is offered, and signs in instead of taking a key", () => {
    expect(LLM_PROVIDER_CHOICES.map((c) => c.id)).toContain("openai-codex");
    expect(signsIn("openai-codex")).toBe(true);
    expect(signsIn("groq")).toBe(false);
    expect(settingsFieldsFor("openai-codex")).toEqual(["LLM_PROVIDER", "LLM_MODEL", "FINNHUB_API_KEY"]);
  });

  it("is a Fallback Provider choice (eodgooch/OpenTerminal#241)", () => {
    expect(FALLBACK_LLM_PROVIDER_CHOICES.map((c) => c.id)).toContain("openai-codex");
  });

  it("is connection-testable, with its sign-in rather than a key (eodgooch/OpenTerminal#242)", () => {
    expect(canTestConnection("openai-codex")).toBe(true);
    expect(buildConnectionTestRequest([], { LLM_PROVIDER: "openai-codex" })).toEqual({ LLM_PROVIDER: "openai-codex" });
  });

  it("asks only for the model on the Setup Wizard's connection step, beside the sign-in panel (eodgooch/OpenTerminal#242)", () => {
    expect(stepFields("connection", "openai-codex")).toEqual(["LLM_MODEL"]);
  });
});
