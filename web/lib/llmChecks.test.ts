import { describe, expect, it } from "vitest";
import { llmFailureText } from "./llmChecks";

// The words a failed LLM Provider check puts in its row's value cell (#88): each kind of failure
// its own, so a refused key reads apart from a provider that is down.
describe("llmFailureText", () => {
  it("names each failure reason", () => {
    expect(llmFailureText("bad-key")).toBe("key refused");
    expect(llmFailureText("unreachable")).toBe("unreachable");
    expect(llmFailureText("unknown-model")).toBe("unknown model");
    expect(llmFailureText("missing-key")).toBe("no key");
    expect(llmFailureText("missing-base-url")).toBe("no base URL");
    expect(llmFailureText("not-signed-in")).toBe("sign-in refused");
    expect(llmFailureText("provider-error")).toBe("provider error");
    expect(llmFailureText("request-failed")).toBe("check failed");
  });
});
