import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AiSetUpNotice from "./AiSetUpNotice";

// The AI widget's set-up link (#51), server-rendered to static markup like the other component tests here.

describe("AiSetUpNotice", () => {
  it("links to Settings › AI while no LLM Provider is configured", () => {
    const html = renderToStaticMarkup(<AiSetUpNotice aiConfigured={false} />);
    expect(html).toMatch(/<a [^>]*href="\/settings\/ai"[^>]*>Set one up in Settings →<\/a>/);
  });

  it("shows nothing once one is, or before the status is known", () => {
    expect(renderToStaticMarkup(<AiSetUpNotice aiConfigured={true} />)).toBe("");
    expect(renderToStaticMarkup(<AiSetUpNotice aiConfigured={undefined} />)).toBe("");
  });
});
