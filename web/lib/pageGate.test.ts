import { describe, expect, it } from "vitest";
import { pageGate, safeNextPath } from "./pageGate";

// Where a page request goes (#17): only the Setup Wizard before the account exists, only the
// sign-in page while signed out, and never back to either once signed in.

describe("pageGate", () => {
  it("sends every page to the Setup Wizard before the account exists", () => {
    expect(pageGate({ pathname: "/", accountExists: false, signedIn: false })).toEqual({ redirect: "/setup" });
    expect(pageGate({ pathname: "/sign-in", accountExists: false, signedIn: false })).toEqual({ redirect: "/setup" });
    expect(pageGate({ pathname: "/setup", accountExists: false, signedIn: false })).toBeNull();
  });

  it("sends every page to sign-in while signed out, remembering where it was going", () => {
    expect(pageGate({ pathname: "/", accountExists: true, signedIn: false })).toEqual({ redirect: "/sign-in" });
    expect(pageGate({ pathname: "/settings/plugins/x", accountExists: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Fsettings%2Fplugins%2Fx",
    });
    expect(pageGate({ pathname: "/setup", accountExists: true, signedIn: false })).toEqual({ redirect: "/sign-in" });
    expect(pageGate({ pathname: "/sign-in", accountExists: true, signedIn: false })).toBeNull();
  });

  it("lets a signed-in owner through, and away from the sign-in and setup pages", () => {
    expect(pageGate({ pathname: "/", accountExists: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/settings/plugins", accountExists: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/sign-in", accountExists: true, signedIn: true })).toEqual({ redirect: "/" });
    expect(pageGate({ pathname: "/setup", accountExists: true, signedIn: true })).toEqual({ redirect: "/" });
  });
});

describe("safeNextPath", () => {
  it("keeps a path on this site", () => {
    expect(safeNextPath("/settings/plugins")).toBe("/settings/plugins");
  });

  it("refuses anything that could leave the site", () => {
    for (const next of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "settings"]) {
      expect(safeNextPath(next)).toBe("/");
    }
  });
});
