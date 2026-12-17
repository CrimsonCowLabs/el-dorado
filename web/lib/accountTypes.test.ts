import { describe, expect, it } from "vitest";
import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPES } from "./accountTypes";

describe("Account Types (ADR-0019, #54)", () => {
  it("names every Account Type", () => {
    for (const t of ACCOUNT_TYPES) expect(ACCOUNT_TYPE_LABELS[t]).toBeTruthy();
  });
});
