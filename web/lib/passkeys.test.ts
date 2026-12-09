import { describe, expect, it } from "vitest";
import { passkeyChoice, type PasskeyStatus } from "./passkeys";

// Whether this page can offer a passkey (#18), and if not, the short reason it shows instead.

const HTTPS_ORIGIN = "https://eldorado.tail1234.ts.net";
const registered: PasskeyStatus = { available: true, origin: HTTPS_ORIGIN, registered: true };
const here = { pageOrigin: HTTPS_ORIGIN, secureContext: true, browserSupports: true };

describe("passkeyChoice", () => {
  it("leads with the passkey over HTTPS at the configured origin once one is registered", () => {
    expect(passkeyChoice("sign-in", registered, here)).toEqual({ usable: true });
  });

  it("works on localhost over plain HTTP, which browsers treat as secure", () => {
    const status = { available: true, origin: "http://localhost:3000", registered: true };
    expect(passkeyChoice("sign-in", status, { ...here, pageOrigin: "http://localhost:3000" })).toEqual({ usable: true });
  });

  it("goes to the password when no passkey is registered, saying so", () => {
    const choice = passkeyChoice("sign-in", { ...registered, registered: false }, here);
    expect(choice.usable).toBe(false);
    expect(!choice.usable && choice.reason).toMatch(/No passkey is registered/);
  });

  it("can register the first passkey when none is registered yet", () => {
    expect(passkeyChoice("register", { ...registered, registered: false }, here)).toEqual({ usable: true });
  });

  it("explains plain HTTP to an IP address, where a passkey can't work", () => {
    const status: PasskeyStatus = {
      available: false,
      origin: "http://192.168.1.20:3000",
      reason: "A passkey can't be tied to an IP address.",
      registered: false,
    };
    const choice = passkeyChoice("sign-in", status, {
      pageOrigin: "http://192.168.1.20:3000",
      secureContext: false,
      browserSupports: true,
    });
    expect(choice).toEqual({ usable: false, reason: "A passkey can't be tied to an IP address." });
  });

  it("explains a page served over plain HTTP, even when the configured origin is HTTPS", () => {
    const choice = passkeyChoice("sign-in", registered, { ...here, pageOrigin: "http://eldorado.lan:3000", secureContext: false });
    expect(!choice.usable && choice.reason).toMatch(/HTTPS/);
  });

  it("points to the configured origin when the page was opened at another one", () => {
    const choice = passkeyChoice("sign-in", registered, { ...here, pageOrigin: "https://other.example" });
    expect(!choice.usable && choice.reason).toContain(HTTPS_ORIGIN);
  });

  it("says so when the browser has no passkey support", () => {
    const choice = passkeyChoice("register", registered, { ...here, browserSupports: false });
    expect(!choice.usable && choice.reason).toMatch(/browser/);
  });

  it("falls back to the password when the status couldn't be loaded", () => {
    expect(passkeyChoice("sign-in", null, here).usable).toBe(false);
  });
});
