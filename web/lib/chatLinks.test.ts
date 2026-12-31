import { describe, expect, it } from "vitest";
import { chatTextParts } from "./chatLinks";

// An AI reply's links to settings items (#220).

describe("chatTextParts", () => {
  it("makes a Markdown link to a settings item a link, by its label", () => {
    expect(chatTextParts("Trading is on: [Trading Switch](/settings/trading-switch).")).toEqual([
      { text: "Trading is on: " },
      { href: "/settings/trading-switch", label: "Trading Switch" },
      { text: "." },
    ]);
  });

  it("makes a bare settings path a link, without a sentence's full stop", () => {
    expect(chatTextParts("Open /settings/brokers/tastytrade. Or (/settings/llm-provider)")).toEqual([
      { text: "Open " },
      { href: "/settings/brokers/tastytrade", label: "/settings/brokers/tastytrade" },
      { text: ". Or (" },
      { href: "/settings/llm-provider", label: "/settings/llm-provider" },
      { text: ")" },
    ]);
    expect(chatTextParts("/settings")).toEqual([{ href: "/settings", label: "/settings" }]);
    expect(chatTextParts("[x](/settings/plugins/%40acme%2Fone)")).toEqual([{ href: "/settings/plugins/%40acme%2Fone", label: "x" }]);
  });

  it("leaves any other link, and text that only looks like a path, as text", () => {
    for (const text of [
      "[click](https://evil.example/settings/trading-switch)",
      "[click](javascript:alert(1))",
      "see https://example.com/settings/x",
      "a/settings/trading-switch",
      "/settingsx",
      "no links here",
    ]) {
      expect(chatTextParts(text)).toEqual([{ text }]);
    }
    expect(chatTextParts("")).toEqual([]);
  });
});
