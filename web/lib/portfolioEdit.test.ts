import { describe, expect, it } from "vitest";
import { portfolioEdit } from "./portfolioEdit";

const manual = { accountType: "taxable", link: null, cashBalance: 500 } as const;
const linked = { accountType: "roth_ira", link: { brokerId: "b" }, cashBalance: null } as const;

describe("portfolioEdit", () => {
  it("shows what's stored, and differs in nothing, with no draft", () => {
    expect(portfolioEdit(manual, {})).toEqual({ accountType: "taxable", cashText: "500", update: {}, dirty: false, cashInvalid: false });
    // A Linked Portfolio's cash is its Broker's: there's none to draft.
    expect(portfolioEdit(linked, {})).toMatchObject({ accountType: "roth_ira", cashText: null, dirty: false });
  });

  it("sends only what differs: the Account Type, the Cash Balance, or both", () => {
    expect(portfolioEdit(manual, { accountType: "roth_ira" }).update).toEqual({ accountType: "roth_ira" });
    expect(portfolioEdit(manual, { cash: "-1,250.50" }).update).toEqual({ cashBalance: -1250.5 });
    expect(portfolioEdit(manual, { accountType: "401k", cash: "$20" })).toMatchObject({
      update: { accountType: "401k", cashBalance: 20 },
      dirty: true,
    });
  });

  it("differs in nothing when the draft says what's stored again", () => {
    expect(portfolioEdit(manual, { accountType: "taxable", cash: "500.00" })).toMatchObject({ update: {}, dirty: false });
    expect(portfolioEdit({ ...manual, cashBalance: null }, { cash: "0" })).toMatchObject({ update: {}, dirty: false });
  });

  it("never sends a Linked Portfolio's cash", () => {
    expect(portfolioEdit(linked, { accountType: "401k", cash: "9" }).update).toEqual({ accountType: "401k" });
  });

  it("marks a Cash Balance that isn't a number: dirty, but nothing to save", () => {
    expect(portfolioEdit(manual, { cash: "abc" })).toMatchObject({ cashText: "abc", update: {}, dirty: true, cashInvalid: true });
    expect(portfolioEdit(manual, { cash: " " })).toMatchObject({ dirty: true, cashInvalid: true });
  });
});
