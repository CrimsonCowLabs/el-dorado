import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import TestConnection from "./TestConnection";
import type { ConnectionTestResult } from "../../lib/connectionTest";

// Test connection (ADR-0010, eodgooch/OpenTerminal#172), server-rendered to static markup like the other
// component tests here.

const render = (state: { available?: boolean; pending?: boolean; result?: ConnectionTestResult | null }) =>
  renderToStaticMarkup(
    <TestConnection
      test={{ available: state.available ?? true, pending: state.pending ?? false, result: state.result ?? null, run: () => {} }}
    />
  );

describe("TestConnection", () => {
  it("offers the test before one has run, and says it doesn't save", () => {
    const html = render({});
    expect(html).toContain("Test connection");
    expect(html).toContain("without saving");
  });

  it("shows nothing when there's no LLM Provider to test", () => {
    expect(render({ available: false })).toBe("");
  });

  it("disables the button while a test runs", () => {
    const html = render({ pending: true });
    expect(html).toContain("Testing…");
    expect(html).toMatch(/<button[^>]*disabled/);
  });

  it("shows success with its message", () => {
    const html = render({ result: { ok: true, model: "m", message: 'Connected to Groq. Model "m" is available.' } });
    expect(html).toContain('class="up"');
    expect(html).toContain("Connected to Groq");
  });

  it("shows a failure's readable reason", () => {
    const html = render({ result: { ok: false, reason: "bad-key", message: "Groq rejected the API key." } });
    expect(html).toContain('class="down"');
    expect(html).toContain("Groq rejected the API key.");
  });

});
