import { describe, expect, it } from "vitest";
import { EXPIRY_CHOICES, isExpired, newApiTokenProblem, scopeText } from "./apiTokens";

// Settings › Profile's API Tokens (#68): what the section offers and says.

describe("apiTokens", () => {
  it("checks the new-token form", () => {
    expect(newApiTokenProblem({ name: " " })).toMatch(/Name the token/);
    expect(newApiTokenProblem({ name: "x".repeat(65) })).toMatch(/at most 64/);
    expect(newApiTokenProblem({ name: "backup" })).toBeNull();
  });

  it("offers the expiries the API server accepts", () => {
    expect(EXPIRY_CHOICES.map((c) => c.days)).toEqual([30, 90, 365, null]);
  });

  it("knows an expired token", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    expect(isExpired({ expiresAt: null }, now)).toBe(false);
    expect(isExpired({ expiresAt: "2026-12-14T00:00:00Z" }, now)).toBe(true);
    expect(isExpired({ expiresAt: "2026-12-15T00:00:00Z" }, now)).toBe(false);
  });

  it("describes a scope", () => {
    expect(scopeText("read")).toBe("Read-only");
    expect(scopeText("full")).toBe("Full access");
  });
});
