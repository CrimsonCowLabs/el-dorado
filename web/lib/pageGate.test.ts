import { describe, expect, it } from "vitest";
import { pageGate, safeNextPath } from "./pageGate";

// Where a page request goes (#17): only the Setup Wizard before the account exists, only the
// sign-in page while signed out, and never back to either once signed in.

describe("pageGate", () => {
  it("sends every page to the Setup Wizard before the account exists", () => {
    expect(pageGate({ pathname: "/", usersExist: false, signedIn: false })).toEqual({ redirect: "/setup" });
    expect(pageGate({ pathname: "/sign-in", usersExist: false, signedIn: false })).toEqual({ redirect: "/setup" });
    expect(pageGate({ pathname: "/setup", usersExist: false, signedIn: false })).toBeNull();
  });

  it("sends every page to sign-in while signed out, remembering where it was going", () => {
    expect(pageGate({ pathname: "/", usersExist: true, signedIn: false })).toEqual({ redirect: "/sign-in" });
    expect(pageGate({ pathname: "/settings", usersExist: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Fsettings",
    });
    expect(pageGate({ pathname: "/accounts", usersExist: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Faccounts",
    });
    expect(pageGate({ pathname: "/settings/plugins/x", usersExist: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Fsettings%2Fplugins%2Fx",
    });
    expect(pageGate({ pathname: "/setup", usersExist: true, signedIn: false })).toEqual({ redirect: "/sign-in" });
    expect(pageGate({ pathname: "/sign-in", usersExist: true, signedIn: false })).toBeNull();
  });

  // A pasted deep link into a Plugin page (ADR-0027, #146) comes back with its view and query.
  it("remembers the query too, and gates Plugin pages like every page", () => {
    expect(pageGate({ pathname: "/p/example/topic/risk", search: "?sort=new", usersExist: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Fp%2Fexample%2Ftopic%2Frisk%3Fsort%3Dnew",
    });
    expect(pageGate({ pathname: "/p/example", search: "", usersExist: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Fp%2Fexample",
    });
    expect(pageGate({ pathname: "/p/example/topic/risk", search: "?sort=new", usersExist: true, signedIn: true })).toBeNull();
    expect(safeNextPath("/p/example/topic/risk?sort=new")).toBe("/p/example/topic/risk?sort=new");
  });

  it("lets a signed-in owner through, and away from the sign-in and setup pages", () => {
    expect(pageGate({ pathname: "/", usersExist: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/accounts", usersExist: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/settings", usersExist: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/settings/ai", usersExist: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/settings/plugins", usersExist: true, signedIn: true })).toBeNull();
    expect(pageGate({ pathname: "/sign-in", usersExist: true, signedIn: true })).toEqual({ redirect: "/" });
    expect(pageGate({ pathname: "/setup", usersExist: true, signedIn: true })).toEqual({ redirect: "/" });
    expect(pageGate({ pathname: "/change-password", usersExist: true, signedIn: true })).toEqual({ redirect: "/" });
  });

  it("serves the sign-up page while signed out, and only once a User exists (#70)", () => {
    expect(pageGate({ pathname: "/sign-up", usersExist: true, signedIn: false })).toBeNull();
    expect(pageGate({ pathname: "/sign-up", usersExist: false, signedIn: false })).toEqual({ redirect: "/setup" });
    expect(pageGate({ pathname: "/sign-up", usersExist: true, signedIn: true })).toEqual({ redirect: "/" });
    expect(pageGate({ pathname: "/sign-up", usersExist: true, signedIn: true, mustChangePassword: true })).toEqual({
      redirect: "/change-password",
    });
  });

  it("serves a User signed in with a temporary password only the page where they choose their own (#67)", () => {
    const gate = (pathname: string) => pageGate({ pathname, usersExist: true, signedIn: true, mustChangePassword: true });
    expect(gate("/change-password")).toBeNull();
    for (const pathname of ["/", "/accounts", "/settings", "/settings/users", "/sign-in", "/setup"]) {
      expect(gate(pathname)).toEqual({ redirect: "/change-password" });
    }
    // Signed out, the page is the sign-in page's like any other.
    expect(pageGate({ pathname: "/change-password", usersExist: true, signedIn: false })).toEqual({
      redirect: "/sign-in?next=%2Fchange-password",
    });
  });
});

describe("safeNextPath", () => {
  it("keeps a path on this site", () => {
    expect(safeNextPath("/accounts")).toBe("/accounts");
    expect(safeNextPath("/settings")).toBe("/settings");
    expect(safeNextPath("/settings/plugins")).toBe("/settings/plugins");
  });

  it("refuses anything that could leave the site", () => {
    for (const next of [null, "", "https://evil.example", "//evil.example", "/\\evil.example", "settings"]) {
      expect(safeNextPath(next)).toBe("/");
    }
  });
});
