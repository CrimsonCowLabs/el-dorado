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
      "/accountsx",
      "/accounts/x",
      "and/or /",
      "[home](/elsewhere)",
      "** not bold",
      "no links here",
    ]) {
      expect(chatTextParts(text)).toEqual([{ text }]);
    }
    expect(chatTextParts("")).toEqual([]);
  });

  // App Help's steps (#221) link the Accounts page and the Workspace, and name labels in bold.
  it("makes the Accounts page a link, and the Workspace a link only as a Markdown link", () => {
    expect(chatTextParts("Open [Accounts](/accounts), or /accounts.")).toEqual([
      { text: "Open " },
      { href: "/accounts", label: "Accounts" },
      { text: ", or " },
      { href: "/accounts", label: "/accounts" },
      { text: "." },
    ]);
    expect(chatTextParts("Open the [Workspace](/).")).toEqual([
      { text: "Open the " },
      { href: "/", label: "Workspace" },
      { text: "." },
    ]);
  });

  it("shows a bold label bold", () => {
    expect(chatTextParts("1. Press **LINK ACCOUNT**, then **LINK**.")).toEqual([
      { text: "1. Press " },
      { strong: "LINK ACCOUNT" },
      { text: ", then " },
      { strong: "LINK" },
      { text: "." },
    ]);
  });
});
