import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PasskeyOfferView } from "./PasskeyOffer";

// The Setup Wizard's passkey offer right after the first User is created (#18).

describe("PasskeyOfferView", () => {
  it("offers to register a passkey, which can be skipped", () => {
    const html = renderToStaticMarkup(<PasskeyOfferView choice={{ usable: true }} />);
    expect(html).toContain("Register a passkey");
    expect(html).toContain("Skip for now");
  });

  it("says why and goes on with the password when a passkey can't work here", () => {
    const reason = "Passkeys need HTTPS (or localhost), and this page came over plain HTTP.";
    const html = renderToStaticMarkup(<PasskeyOfferView choice={{ usable: false, reason }} />);
    expect(html).toContain(reason);
    expect(html).toContain("Continue");
    expect(html).not.toContain("Register a passkey");
  });
});
