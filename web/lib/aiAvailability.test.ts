import { describe, expect, it } from "vitest";
import { aiSourceNote, type AiAvailability } from "./aiAvailability";

// The line Settings › AI shows about whose LLM Provider the AI assistant uses (ADR-0021, #69).

const ai = (overrides: Partial<AiAvailability>): AiAvailability => ({
  available: false,
  source: null,
  sharedAi: false,
  ownIsServers: false,
  ...overrides,
});

describe("aiSourceNote", () => {
  it("says nothing until it knows, or when the User's own LLM Provider answers", () => {
    expect(aiSourceNote(undefined)).toBeNull();
    expect(aiSourceNote(ai({ available: true, source: "own" }))).toBeNull();
  });

  it("asks a User with none, own or shared, to set up their own", () => {
    expect(aiSourceNote(ai({}))).toMatch(/Set up your own LLM Provider/);
  });

  it("tells a User on the server's LLM Provider that an Admin shares it, and theirs would win", () => {
    expect(aiSourceNote(ai({ available: true, source: "shared", sharedAi: true }))).toMatch(/server's LLM Provider, which an Admin shares/);
  });

  it("tells the first Admin that theirs is the server's, and whether Shared AI lends it", () => {
    expect(aiSourceNote(ai({ ownIsServers: true, source: "own", available: true }))).toMatch(/Turn on Shared AI/);
    expect(aiSourceNote(ai({ ownIsServers: true, source: "own", available: true, sharedAi: true }))).toMatch(/with Shared AI on/);
  });

  it("asks the first Admin to set up theirs, the server's, while they have none", () => {
    expect(aiSourceNote(ai({ ownIsServers: true, sharedAi: true }))).toMatch(/Set up your LLM Provider below.*server's/);
  });
});
