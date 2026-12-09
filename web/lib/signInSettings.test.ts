import { describe, expect, it } from "vitest";
import { newPasswordProblem, signedOutMessage } from "./signInSettings";

// The checks Settings' Password section (#19) makes before asking the API server, which applies
// the same length rule and has the last word.

describe("newPasswordProblem", () => {
  const current = { proof: "password" as const, currentPassword: "correct horse battery" };

  it("accepts a new password of at least 8 characters typed the same twice", () => {
    expect(newPasswordProblem({ ...current, newPassword: "a brand new password", confirm: "a brand new password" })).toBeNull();
  });

  it("needs the current password unless confirming with a passkey", () => {
    const fields = { newPassword: "a brand new password", confirm: "a brand new password" };
    expect(newPasswordProblem({ ...fields, proof: "password", currentPassword: "" })).toBe("Enter your current password.");
    expect(newPasswordProblem({ ...fields, proof: "passkey", currentPassword: "" })).toBeNull();
  });

  it("refuses a short new password, so the password can never be cleared", () => {
    expect(newPasswordProblem({ ...current, newPassword: "", confirm: "" })).toBe("Use a password of at least 8 characters.");
    expect(newPasswordProblem({ ...current, newPassword: "short", confirm: "short" })).toBe(
      "Use a password of at least 8 characters."
    );
  });

  it("refuses a new password typed differently twice", () => {
    expect(newPasswordProblem({ ...current, newPassword: "a brand new password", confirm: "a brand new passwrod" })).toBe(
      "The new passwords don't match."
    );
  });
});

describe("signedOutMessage", () => {
  it("counts the sessions it ended", () => {
    expect(signedOutMessage(0)).toBe("No other session was signed in.");
    expect(signedOutMessage(1)).toBe("Signed out 1 other session.");
    expect(signedOutMessage(3)).toBe("Signed out 3 other sessions.");
  });
});
