import { afterEach, describe, expect, it, vi } from "vitest";

// #190: the government data sources identify us by a contact string read once at import.
// An empty value (`export SEC_EDGAR_CONTACT=`, or compose's `${VAR:-}`) means unset, so the
// User-Agent keeps the documented default contact rather than becoming "OpenTerminal ".
async function freshImport<T>(path: string, env: Record<string, string>): Promise<T> {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import(path)) as T;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("contact User-Agents", () => {
  it("SEC EDGAR falls back to the default contact when SEC_EDGAR_CONTACT is empty", async () => {
    const { SEC_UA } = await freshImport<typeof import("./secedgar.js")>("./secedgar.js", { SEC_EDGAR_CONTACT: "" });
    expect(SEC_UA).toBe("OpenTerminal admin@example.com");
  });

  it("SEC EDGAR uses a set SEC_EDGAR_CONTACT", async () => {
    const { SEC_UA } = await freshImport<typeof import("./secedgar.js")>("./secedgar.js", { SEC_EDGAR_CONTACT: "me@example.org" });
    expect(SEC_UA).toBe("OpenTerminal me@example.org");
  });

  it("Senate eFD skips an empty SENATE_EFD_CONTACT for SEC_EDGAR_CONTACT", async () => {
    const { SENATE_UA } = await freshImport<typeof import("./senateefd.js")>("./senateefd.js", {
      SENATE_EFD_CONTACT: "",
      SEC_EDGAR_CONTACT: "me@example.org",
    });
    expect(SENATE_UA).toBe("OpenTerminal me@example.org");
  });

  it("Senate eFD falls back to the default contact when both contacts are empty", async () => {
    const { SENATE_UA } = await freshImport<typeof import("./senateefd.js")>("./senateefd.js", {
      SENATE_EFD_CONTACT: "",
      SEC_EDGAR_CONTACT: "",
    });
    expect(SENATE_UA).toBe("OpenTerminal admin@example.com");
  });

  it("House Clerk falls back to the default contact when HOUSE_CLERK_CONTACT is empty", async () => {
    const { HOUSE_UA } = await freshImport<typeof import("./houseClerk.js")>("./houseClerk.js", { HOUSE_CLERK_CONTACT: "" });
    expect(HOUSE_UA).toBe("OpenTerminal admin@example.com");
  });
});
