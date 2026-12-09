import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { PasskeySettingsView } from "./PasskeySettings";

// Settings' Passkeys section (#18, #19), server-rendered to static markup.

const laptop = { id: "c1", name: "Work laptop", addedAt: "2026-11-01T09:00:00.000Z", lastUsedAt: "2026-12-07T18:30:00.000Z" };
const phone = { id: "c2", name: "Phone", addedAt: "2026-11-20T09:00:00.000Z", lastUsedAt: null };

describe("PasskeySettingsView", () => {
  it("offers to add a passkey on this device when one can work here", () => {
    const html = renderToStaticMarkup(<PasskeySettingsView choice={{ usable: true }} />);
    expect(html).toMatch(/<button[^>]*>Add a passkey<\/button>/);
  });

  it("says why, with no Add button, when a passkey can't work here", () => {
    const reason = "Passkeys need HTTPS (or localhost), and this page came over plain HTTP.";
    const html = renderToStaticMarkup(<PasskeySettingsView choice={{ usable: false, reason }} />);
    expect(html).toContain(reason);
    expect(html).not.toContain("Add a passkey");
  });

  it("confirms a registered passkey", () => {
    const html = renderToStaticMarkup(
      <PasskeySettingsView choice={{ usable: true }} result={{ ok: true, message: "Passkey registered on this device." }} />
    );
    expect(html).toContain("Passkey registered on this device.");
  });

  it("lists each passkey with its name, when it was added and when it was last used", () => {
    const html = renderToStaticMarkup(<PasskeySettingsView choice={{ usable: true }} passkeys={[laptop, phone]} />);
    expect(html).toContain("Work laptop");
    expect(html).toContain("Phone");
    expect(html).toMatch(/Added [^<]*2026/);
    expect(html).toMatch(/Last used [^<]*2026/);
    expect(html).toContain("Never used");
    expect(html.match(/>Rename</g)).toHaveLength(2);
    expect(html.match(/>Remove</g)).toHaveLength(2);
  });

  it("still lists the passkeys, to rename or remove, where a new one can't be added", () => {
    const html = renderToStaticMarkup(
      <PasskeySettingsView choice={{ usable: false, reason: "Not here." }} passkeys={[laptop]} />
    );
    expect(html).toContain("Work laptop");
    expect(html).toContain(">Remove<");
  });

  it("asks before removing a passkey, saying it will no longer sign in", () => {
    const html = renderToStaticMarkup(
      <PasskeySettingsView choice={{ usable: true }} passkeys={[laptop, phone]} confirmingRemove="c1" />
    );
    expect(html).toMatch(/Remove .*Work laptop.*\?/);
    expect(html).toMatch(/can no longer sign in/);
    expect(html).toMatch(/<button[^>]*>Yes, remove<\/button>/);
    expect(html).toMatch(/<button[^>]*>Cancel<\/button>/);
  });

  it("edits a name in place while renaming", () => {
    const html = renderToStaticMarkup(
      <PasskeySettingsView choice={{ usable: true }} passkeys={[laptop]} renaming={{ id: "c1", name: "Laptop" }} />
    );
    expect(html).toMatch(/<input[^>]*value="Laptop"/);
    expect(html).toMatch(/<button[^>]*>Save name<\/button>/);
  });

  it("says when no passkey is registered yet", () => {
    const html = renderToStaticMarkup(<PasskeySettingsView choice={{ usable: true }} passkeys={[]} />);
    expect(html).toContain("No passkeys yet");
  });
});
