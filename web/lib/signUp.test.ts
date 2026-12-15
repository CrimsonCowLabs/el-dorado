import { describe, expect, it } from "vitest";
import { inviteFrom, signUpPage } from "./signUp";

// The sign-up page (#70): the form for an invite that can be used, and otherwise why not.

describe("signUpPage", () => {
  it("shows the form for a valid invite while Sign-up is Invite", () => {
    expect(signUpPage("tok", { signUpMode: "invite", invite: "valid" })).toEqual({ kind: "form", invite: "tok" });
  });

  it("says why an invite can't be used: used, expired or revoked", () => {
    const message = (invite: "used" | "expired" | "unknown") => {
      const page = signUpPage("tok", { signUpMode: "invite", invite });
      return page.kind === "refused" ? page.message : "";
    };
    expect(message("used")).toMatch(/already been used/);
    expect(message("expired")).toMatch(/expired/);
    expect(message("unknown")).toMatch(/isn't valid/);
  });

  it("refuses without an invite, while Sign-up is Closed, and when the check fails", () => {
    expect(signUpPage(undefined, { signUpMode: "invite" })).toMatchObject({ kind: "refused", message: expect.stringMatching(/invite link/) });
    expect(signUpPage("tok", { signUpMode: "closed", invite: "unknown" })).toMatchObject({
      kind: "refused",
      message: expect.stringMatching(/closed/),
    });
    expect(signUpPage("tok", null)).toMatchObject({ kind: "refused" });
  });
});

describe("inviteFrom", () => {
  it("reads the invite link's token", () => {
    expect(inviteFrom("?invite=a%2Bb")).toBe("a+b");
    expect(inviteFrom("?invite=")).toBeUndefined();
    expect(inviteFrom("")).toBeUndefined();
  });
});
