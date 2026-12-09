import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PasskeySettingsView } from "./PasskeySettings";

// Settings' Passkeys section (#18), server-rendered to static markup.

describe("PasskeySettingsView", () => {
  it("offers to add a passkey on this device when one can work here", () => {
    const html = renderToStaticMarkup(<PasskeySettingsView choice={{ usable: true }} />);
    expect(html).toMatch(/<button[^>]*>Add a passkey<\/button>/);
  });

  it("says why, with no button, when a passkey can't work here", () => {
    const reason = "Passkeys need HTTPS (or localhost), and this page came over plain HTTP.";
    const html = renderToStaticMarkup(<PasskeySettingsView choice={{ usable: false, reason }} />);
    expect(html).toContain(reason);
    expect(html).not.toContain("<button");
  });

  it("confirms a registered passkey", () => {
    const html = renderToStaticMarkup(
      <PasskeySettingsView choice={{ usable: true }} result={{ ok: true, message: "Passkey registered on this device." }} />
    );
    expect(html).toContain("Passkey registered on this device.");
  });
});
