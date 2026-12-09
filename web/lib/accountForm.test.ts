import { describe, expect, it } from "vitest";
import { newAccountProblem } from "./accountForm";

// The Setup Wizard's account step (#17) checks what it can before asking the server, which
// applies the same rules again.

describe("newAccountProblem", () => {
  it("accepts a username and a matching password of at least 8 characters", () => {
    expect(newAccountProblem({ username: "aaron", password: "12345678", confirm: "12345678" })).toBeNull();
  });

  it("asks for a username", () => {
    expect(newAccountProblem({ username: "   ", password: "12345678", confirm: "12345678" })).toMatch(/username/i);
  });

  it("asks for a longer password", () => {
    expect(newAccountProblem({ username: "aaron", password: "1234567", confirm: "1234567" })).toMatch(/8 characters/);
  });

  it("asks for the same password twice", () => {
    expect(newAccountProblem({ username: "aaron", password: "12345678", confirm: "12345679" })).toMatch(/match/);
  });
});
