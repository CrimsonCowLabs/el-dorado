import { describe, expect, it } from "vitest";
import {
  deleteConfirmed,
  inviteLink,
  inviteStatusText,
  isSignedInUser,
  newUserProblem,
  parseMaxUsers,
  signUpModeText,
  userStatus,
  type Invite,
  type UserAccount,
} from "./users";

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

  it("says what Sign-up Closed and Invite mean", () => {
    expect(signUpModeText("closed")).toMatch(/^Closed: only an Admin adds Users/);
    expect(signUpModeText("invite")).toMatch(/^Invite: .*once within 7 days/);
    expect(signUpModeText("open")).toMatch(/^Open: anyone .*5 tries an hour/);
  });

  // #70
  it("makes an invite's link to the sign-up page", () => {
    expect(inviteLink("https://eldorado.example", "a+b/c")).toBe("https://eldorado.example/sign-up?invite=a%2Bb%2Fc");
  });

  it("describes an invite's state", () => {
    const invite: Invite = {
      id: 1,
      createdBy: "Ann",
      createdAt: "2026-12-14T12:00:00.000Z",
      expiresAt: "2026-12-21T12:00:00.000Z",
      status: "pending",
      usedBy: null,
    };
    expect(inviteStatusText(invite)).toBe("Unused · expires 2026-12-21");
    expect(inviteStatusText({ ...invite, status: "expired" })).toBe("Expired 2026-12-21");
    expect(inviteStatusText({ ...invite, status: "used", usedBy: "Bea" })).toBe("Used by Bea");
    expect(inviteStatusText({ ...invite, status: "used" })).toBe("Used");
  });

  it("reads the maximum number of Users an Admin typed (#71)", () => {
    expect(parseMaxUsers(" 25 ")).toEqual({ max: 25 });
    expect(parseMaxUsers("")).toEqual({ max: null });
    for (const bad of ["0", "-3", "2.5", "ten", "1234567890"]) expect(parseMaxUsers(bad)).toHaveProperty("problem");
  });
});
