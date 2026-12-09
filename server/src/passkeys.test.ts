import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PasskeysUnavailableError, openPasskeys, relyingPartyFor, type Passkeys } from "./passkeys.js";
import { createSoftAuthenticator, type SoftAuthenticator } from "./passkeys.testSupport.js";

// Passkeys for the Owner Account (#18, ADR-0016).

describe("relyingPartyFor", () => {
  // The passkeys' RP ID and expected origin come from the configured web origin (WEB_ORIGIN).
  // Browsers allow passkeys only in a secure context, and never for a bare IP address, so those
  // origins get a reason instead of a relying party.

  it("uses an HTTPS origin's host name as the RP ID and the origin itself as the expected origin", () => {
    expect(relyingPartyFor("https://eldorado.tail1234.ts.net")).toEqual({
      available: true,
      id: "eldorado.tail1234.ts.net",
      origin: "https://eldorado.tail1234.ts.net",
    });
  });

  it("keeps a non-default port in the origin but not in the RP ID", () => {
    expect(relyingPartyFor("https://home.example:8443/")).toEqual({
      available: true,
      id: "home.example",
      origin: "https://home.example:8443",
    });
  });

  it("allows plain HTTP on localhost, which browsers treat as a secure context", () => {
    expect(relyingPartyFor("http://localhost:3000")).toEqual({
      available: true,
      id: "localhost",
      origin: "http://localhost:3000",
    });
  });

  it("refuses plain HTTP to a host name", () => {
    const rp = relyingPartyFor("http://eldorado.lan:3000");
    expect(rp).toMatchObject({ available: false, origin: "http://eldorado.lan:3000" });
    expect(rp.available === false && rp.reason).toMatch(/HTTPS/);
  });

  it("refuses an IP address, even over HTTPS", () => {
    for (const origin of [
      "http://192.168.1.20:3000",
      "https://100.101.102.103",
      "https://[fd7a:115c::1]",
      "http://127.0.0.1:3000",
    ]) {
      const rp = relyingPartyFor(origin);
      expect(rp.available, origin).toBe(false);
      expect(rp.available === false && rp.reason, origin).toMatch(/IP address/);
    }
  });

  it("refuses an origin that isn't a URL", () => {
    expect(relyingPartyFor("not a url").available).toBe(false);
  });
});

// The ceremonies, with a software authenticator making real signed responses.

const RP = { id: "eldorado.tail1234.ts.net", origin: "https://eldorado.tail1234.ts.net" };

describe("passkeys", () => {
  let sqlite: Database.Database;
  let now: number;
  let passkeys: Passkeys;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    now = Date.parse("2026-12-08T12:00:00Z");
    passkeys = openPasskeys(sqlite, { relyingParty: relyingPartyFor(RP.origin), now: () => now });
  });

  afterEach(() => sqlite.close());

  async function registered(authenticator = createSoftAuthenticator()) {
    const options = await passkeys.registrationOptions("aaron");
    const response = authenticator.register({ challenge: options.challenge, origin: RP.origin, rpId: RP.id });
    expect(await passkeys.register(response)).toBe(true);
    return authenticator;
  }

  async function signInWith(authenticator: SoftAuthenticator, { origin = RP.origin, rpId = RP.id } = {}) {
    const { challenge } = await passkeys.signInOptions();
    return authenticator.signIn({ challenge, origin, rpId });
  }

  it("has none registered on a fresh database", () => {
    expect(passkeys.status()).toEqual({ available: true, origin: RP.origin, registered: false });
  });

  it("offers registration for the relying party, naming the owner and requiring a discoverable, verified passkey", async () => {
    const options = await passkeys.registrationOptions("aaron");
    expect(options.rp).toEqual({ id: RP.id, name: "El Dorado" });
    expect(options.user.name).toBe("aaron");
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
  });

  it("registers a passkey and then signs in with it", async () => {
    const authenticator = await registered();
    expect(passkeys.status().registered).toBe(true);
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(true);
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(true);
  });

  it("keeps more than one passkey, one per device, and excludes them from the next registration", async () => {
    const laptop = await registered();
    const phone = await registered();
    expect(await passkeys.verifySignIn(await signInWith(laptop))).toBe(true);
    expect(await passkeys.verifySignIn(await signInWith(phone))).toBe(true);
    const options = await passkeys.registrationOptions("aaron");
    expect(options.excludeCredentials?.map((c) => c.id).sort()).toEqual(
      [laptop.credentialId, phone.credentialId].sort()
    );
  });

  it("registers every passkey under the same user handle", async () => {
    const first = await passkeys.registrationOptions("aaron");
    await passkeys.register(
      createSoftAuthenticator().register({ challenge: first.challenge, origin: RP.origin, rpId: RP.id })
    );
    const second = await passkeys.registrationOptions("aaron");
    expect(second.user.id).toBe(first.user.id);
  });

  it("refuses a passkey nobody registered", async () => {
    await registered();
    expect(await passkeys.verifySignIn(await signInWith(createSoftAuthenticator()))).toBe(false);
  });

  it("refuses a registration made for another origin or RP ID", async () => {
    const elsewhere = createSoftAuthenticator();
    const options = await passkeys.registrationOptions("aaron");
    expect(
      await passkeys.register(
        elsewhere.register({ challenge: options.challenge, origin: "https://evil.example", rpId: RP.id })
      )
    ).toBe(false);
    const again = await passkeys.registrationOptions("aaron");
    expect(
      await passkeys.register(elsewhere.register({ challenge: again.challenge, origin: RP.origin, rpId: "evil.example" }))
    ).toBe(false);
    expect(passkeys.status().registered).toBe(false);
  });

  it("refuses a sign-in made for another origin or RP ID", async () => {
    const authenticator = await registered();
    expect(await passkeys.verifySignIn(await signInWith(authenticator, { origin: "https://evil.example" }))).toBe(false);
    expect(await passkeys.verifySignIn(await signInWith(authenticator, { rpId: "evil.example" }))).toBe(false);
  });

  it("refuses a replayed sign-in: each challenge works once", async () => {
    const authenticator = await registered();
    const response = await signInWith(authenticator);
    expect(await passkeys.verifySignIn(response)).toBe(true);
    expect(await passkeys.verifySignIn(response)).toBe(false);
  });

  it("refuses a replayed registration", async () => {
    const options = await passkeys.registrationOptions("aaron");
    const response = createSoftAuthenticator().register({ challenge: options.challenge, origin: RP.origin, rpId: RP.id });
    expect(await passkeys.register(response)).toBe(true);
    expect(await passkeys.register(response)).toBe(false);
  });

  it("refuses a registration challenge used to sign in, and the other way round", async () => {
    const authenticator = await registered();
    const registration = await passkeys.registrationOptions("aaron");
    expect(
      await passkeys.verifySignIn(
        authenticator.signIn({ challenge: registration.challenge, origin: RP.origin, rpId: RP.id })
      )
    ).toBe(false);
    const signIn = await passkeys.signInOptions();
    expect(
      await passkeys.register(
        createSoftAuthenticator().register({ challenge: signIn.challenge, origin: RP.origin, rpId: RP.id })
      )
    ).toBe(false);
  });

  it("refuses a challenge it never handed out", async () => {
    const authenticator = await registered();
    const response = authenticator.signIn({ challenge: "bm90LWEtY2hhbGxlbmdl", origin: RP.origin, rpId: RP.id });
    expect(await passkeys.verifySignIn(response)).toBe(false);
  });

  it("refuses a challenge after it expires", async () => {
    const authenticator = await registered();
    const { challenge } = await passkeys.signInOptions();
    now += 6 * 60 * 1000;
    expect(await passkeys.verifySignIn(authenticator.signIn({ challenge, origin: RP.origin, rpId: RP.id }))).toBe(false);
  });

  it("refuses a response with a tampered signature", async () => {
    const authenticator = await registered();
    const response = await signInWith(authenticator);
    const signature = Buffer.from(response.response.signature, "base64url");
    signature[signature.length - 1] ^= 0xff;
    const tampered = { ...response, response: { ...response.response, signature: signature.toString("base64url") } };
    expect(await passkeys.verifySignIn(tampered)).toBe(false);
  });

  it("refuses a response whose client data was changed after signing", async () => {
    const authenticator = await registered();
    const response = await signInWith(authenticator);
    const clientData = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString());
    const changed = Buffer.from(JSON.stringify({ ...clientData, crossOrigin: true })).toString("base64url");
    expect(await passkeys.verifySignIn({ ...response, response: { ...response.response, clientDataJSON: changed } })).toBe(
      false
    );
  });

  it("refuses a signature counter that didn't go up, as from a cloned authenticator", async () => {
    const authenticator = await registered();
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(true);
    authenticator.counter -= 1;
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(false);
  });

  it("refuses something that isn't a WebAuthn response", async () => {
    await registered();
    expect(await passkeys.verifySignIn({ id: "x" })).toBe(false);
    expect(await passkeys.verifySignIn(null)).toBe(false);
    expect(await passkeys.register("nonsense")).toBe(false);
  });

  it("stores only public-key credentials", async () => {
    await registered();
    const columns = (sqlite.prepare("PRAGMA table_info(owner_passkeys)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual([
      "credential_id",
      "public_key",
      "counter",
      "transports",
      "created_at",
      "last_used_at",
      "name",
    ]);
  });

  it("names passkeys registered before #19, in the order they were added", () => {
    const old = new Database(":memory:");
    old.exec(`CREATE TABLE owner_passkeys (credential_id TEXT PRIMARY KEY, public_key BLOB NOT NULL,
      counter INTEGER NOT NULL, transports TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT)`);
    const insert = old.prepare("INSERT INTO owner_passkeys VALUES (?, x'00', 0, '[]', ?, NULL)");
    insert.run("phone", "2026-11-02T00:00:00.000Z");
    insert.run("laptop", "2026-11-01T00:00:00.000Z");
    const upgraded = openPasskeys(old, { relyingParty: relyingPartyFor(RP.origin) });
    expect(upgraded.list().map((p) => [p.id, p.name])).toEqual([
      ["laptop", "Passkey 1"],
      ["phone", "Passkey 2"],
    ]);
    old.close();
  });

  it("gives a new passkey a name no other passkey has", async () => {
    const first = await registered();
    await registered();
    passkeys.remove(first.credentialId);
    await registered();
    expect(passkeys.list().map((p) => p.name)).toEqual(["Passkey 2", "Passkey 3"]);
  });

  it("renames and removes a passkey; a removed one no longer signs in", async () => {
    const laptop = await registered();
    const phone = await registered();
    expect(passkeys.rename(laptop.credentialId, "  Work laptop  ")).toBe(true);
    expect(passkeys.list().map((p) => p.name)).toEqual(["Work laptop", "Passkey 2"]);
    expect(passkeys.remove(laptop.credentialId)).toBe(true);
    expect(await passkeys.verifySignIn(await signInWith(laptop))).toBe(false);
    expect(await passkeys.verifySignIn(await signInWith(phone))).toBe(true);
    expect(passkeys.rename("unknown", "x")).toBe(false);
    expect(passkeys.remove("unknown")).toBe(false);
  });

  it("confirms the owner with a fresh passkey answer, whose challenge can't be used to sign in", async () => {
    const authenticator = await registered();
    const confirm = await passkeys.confirmationOptions();
    const answer = authenticator.signIn({ challenge: confirm.challenge, origin: RP.origin, rpId: RP.id });
    expect(await passkeys.verifySignIn(answer)).toBe(false);
    const again = await passkeys.confirmationOptions();
    expect(
      await passkeys.verifyConfirmation(authenticator.signIn({ challenge: again.challenge, origin: RP.origin, rpId: RP.id }))
    ).toBe(true);
    expect(await passkeys.verifyConfirmation(await signInWith(authenticator))).toBe(false);
  });

  it("offers nothing when the web origin can't use passkeys", async () => {
    const plain = openPasskeys(sqlite, { relyingParty: relyingPartyFor("http://192.168.1.20:3000") });
    expect(plain.status()).toMatchObject({ available: false, registered: false, origin: "http://192.168.1.20:3000" });
    await expect(plain.registrationOptions("aaron")).rejects.toBeInstanceOf(PasskeysUnavailableError);
    await expect(plain.signInOptions()).rejects.toBeInstanceOf(PasskeysUnavailableError);
  });
});
