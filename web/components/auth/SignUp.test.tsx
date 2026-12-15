import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { SignUpView } from "./SignUp";

// The sign-up page (#70), server-rendered to static markup: the form for a usable invite, asking
// for the password twice, and otherwise why there is none, with the way to the sign-in page.

describe("SignUpView", () => {
  it("shows the form to choose a username and password, the password twice", () => {
    const html = renderToStaticMarkup(<SignUpView page={{ kind: "form", invite: "tok" }} />);
    expect(html).toContain("SIGN UP");
    expect(html).toContain("Create account");
    expect(html.match(/type="password"/g)).toHaveLength(2);
    expect(html).toContain('autoComplete="new-password"');
    expect(html).toContain('href="/sign-in"');
  });

  it("says why an invite can't be used, with no form", () => {
    const html = renderToStaticMarkup(<SignUpView page={{ kind: "refused", message: "This invite has expired." }} />);
    expect(html).toContain("This invite has expired.");
    expect(html).not.toContain('type="password"');
    expect(html).toContain('href="/sign-in"');
  });

  it("waits while it checks the invite", () => {
    const html = renderToStaticMarkup(<SignUpView page={undefined} />);
    expect(html).toContain("SIGN UP");
    expect(html).not.toContain('type="password"');
  });

  it("asks anyone to create an account while Sign-up is Open (#71), with no invite", () => {
    const html = renderToStaticMarkup(<SignUpView page={{ kind: "form" }} />);
    expect(html).toContain("Create an account on El Dorado");
    expect(html).not.toContain("invited");
    expect(html.match(/type="password"/g)).toHaveLength(2);
  });
});
