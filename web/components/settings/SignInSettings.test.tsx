import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PasswordSettingsView, SessionSettingsView } from "./SignInSettings";

// Settings' Password and Sessions sections (#19), server-rendered to static markup.

describe("PasswordSettingsView", () => {
  const fields = { currentPassword: "", newPassword: "", confirm: "" };

  it("asks for the current password and the new one twice", () => {
    const html = renderToStaticMarkup(<PasswordSettingsView fields={fields} proof="password" canUsePasskey={false} />);
    expect(html).toMatch(/Current password[\s\S]*autocomplete="current-password"/i);
    expect(html.match(/autocomplete="new-password"/gi)).toHaveLength(2);
    expect(html).toMatch(/<button[^>]*>Change password<\/button>/);
    expect(html).not.toContain("passkey");
  });

  it("offers a passkey instead of the current password when one can be used here", () => {
    const html = renderToStaticMarkup(<PasswordSettingsView fields={fields} proof="password" canUsePasskey />);
    expect(html).toContain("Use a passkey instead");
  });

  it("drops the current password when confirming with a passkey", () => {
    const html = renderToStaticMarkup(<PasswordSettingsView fields={fields} proof="passkey" canUsePasskey />);
    expect(html).not.toContain("Current password");
    expect(html).toMatch(/<button[^>]*>Confirm with passkey and change<\/button>/);
    expect(html).toContain("Use the current password instead");
  });

  it("says the other sessions were signed out once it's changed", () => {
    const html = renderToStaticMarkup(
      <PasswordSettingsView
        fields={fields}
        proof="password"
        canUsePasskey={false}
        result={{ ok: true, message: "Password changed. Every other session is signed out." }}
      />
    );
    expect(html).toContain("Every other session is signed out.");
  });
});

describe("SessionSettingsView", () => {
  it("offers to sign out every other session", () => {
    const html = renderToStaticMarkup(<SessionSettingsView />);
    expect(html).toMatch(/<button[^>]*>Sign out other sessions<\/button>/);
    expect(html).toMatch(/stays signed in/);
  });

  it("reports how many were signed out", () => {
    const html = renderToStaticMarkup(<SessionSettingsView result={{ ok: true, message: "Signed out 2 other sessions." }} />);
    expect(html).toContain("Signed out 2 other sessions.");
  });
});
