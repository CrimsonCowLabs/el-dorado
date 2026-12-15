import { describe, expect, it } from "vitest";
import { deleteConfirmed, isSignedInUser, newUserProblem, signUpModeText, userStatus, type UserAccount } from "./users";

// Settings › Users (#67): what the page offers and says, before the API server has the last word.

const bea: UserAccount = { id: 2, username: "Bea", role: "user", disabled: false, mustChangePassword: false, createdAt: "" };

describe("users", () => {
  it("checks the Add User form", () => {
    expect(newUserProblem({ username: " ", password: "long enough" })).toBe("Enter a username.");
    expect(newUserProblem({ username: "cy", password: "short" })).toMatch(/at least 8/);
    expect(newUserProblem({ username: "cy", password: "long enough" })).toBeNull();
  });

  it("deletes only once the username is typed exactly", () => {
    expect(deleteConfirmed("Bea", bea)).toBe(true);
    expect(deleteConfirmed(" Bea ", bea)).toBe(true);
    expect(deleteConfirmed("bea", bea)).toBe(false);
    expect(deleteConfirmed("", bea)).toBe(false);
  });

  it("describes a User's role and status", () => {
    expect(userStatus(bea)).toEqual(["User"]);
    expect(userStatus({ ...bea, role: "admin", disabled: true, mustChangePassword: true })).toEqual(["Admin", "Disabled", "Temporary password"]);
  });

  it("knows the signed-in User by username, case-insensitively", () => {
    expect(isSignedInUser(bea, "bea")).toBe(true);
    expect(isSignedInUser(bea, "ann")).toBe(false);
    expect(isSignedInUser(bea, undefined)).toBe(false);
  });

  it("says what Sign-up Closed means", () => {
    expect(signUpModeText("closed")).toMatch(/^Closed: only an Admin adds Users/);
  });
});
