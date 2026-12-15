import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PasskeysUnavailableError, openPasskeys, relyingPartyFor, type Passkeys } from "./passkeys.js";
import { createSoftAuthenticator, type SoftAuthenticator } from "./passkeys.testSupport.js";

// Passkeys (#18, ADR-0016), each a User's (ADR-0021, #60).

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
const AARON = { id: 1, username: "aaron" };
const BEA = { id: 2, username: "bea" };

describe("passkeys", () => {
  let sqlite: Database.Database;
  let now: number;
  let passkeys: Passkeys;

  beforeEach(() => {
    sqlite = new Database(":memory:");
    now = Date.parse("2026-12-08T12:00:00Z");
    passkeys = openPasskeys(sqlite, { relyingParty: relyingPartyFor(RP.origin), now: () => now });
    addUser(AARON);
  });

  /** A User, put straight in the table, as the Owner Account store would make one. */
  function addUser({ id, username }: { id: number; username: string }) {
    sqlite
      .prepare("INSERT INTO users (id, username, password_hash, created_at, password_changed_at) VALUES (?, ?, 'x', 'now', 'now')")
      .run(id, username);
  }

  afterEach(() => sqlite.close());

  async function registered(authenticator = createSoftAuthenticator()) {
    const options = await passkeys.registrationOptions(AARON);
    const response = authenticator.register({ challenge: options.challenge, origin: RP.origin, rpId: RP.id });
    expect(await passkeys.register(1, response)).toBe(true);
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
    const options = await passkeys.registrationOptions(AARON);
    expect(options.rp).toEqual({ id: RP.id, name: "El Dorado" });
    expect(options.user.name).toBe("aaron");
    expect(options.authenticatorSelection).toMatchObject({ residentKey: "required", userVerification: "required" });
  });

  it("registers a passkey and then signs in with it", async () => {
    const authenticator = await registered();
    expect(passkeys.status().registered).toBe(true);
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(1);
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(1);
  });

  it("keeps more than one passkey, one per device, and excludes them from the next registration", async () => {
    const laptop = await registered();
    const phone = await registered();
    expect(await passkeys.verifySignIn(await signInWith(laptop))).toBe(1);
    expect(await passkeys.verifySignIn(await signInWith(phone))).toBe(1);
    const options = await passkeys.registrationOptions(AARON);
    expect(options.excludeCredentials?.map((c) => c.id).sort()).toEqual(
      [laptop.credentialId, phone.credentialId].sort()
    );
  });

  it("registers every passkey under the same user handle", async () => {
    const first = await passkeys.registrationOptions(AARON);
    await passkeys.register(
        1,
      createSoftAuthenticator().register({ challenge: first.challenge, origin: RP.origin, rpId: RP.id })
    );
    const second = await passkeys.registrationOptions(AARON);
    expect(second.user.id).toBe(first.user.id);
  });

  it("refuses a passkey nobody registered", async () => {
    await registered();
    expect(await passkeys.verifySignIn(await signInWith(createSoftAuthenticator()))).toBeNull();
  });

  it("refuses a registration made for another origin or RP ID", async () => {
    const elsewhere = createSoftAuthenticator();
    const options = await passkeys.registrationOptions(AARON);
    expect(
      await passkeys.register(
        1,
        elsewhere.register({ challenge: options.challenge, origin: "https://evil.example", rpId: RP.id })
      )
    ).toBe(false);
    const again = await passkeys.registrationOptions(AARON);
    expect(
      await passkeys.register(1, elsewhere.register({ challenge: again.challenge, origin: RP.origin, rpId: "evil.example" }))
    ).toBe(false);
    expect(passkeys.status().registered).toBe(false);
  });

  it("refuses a sign-in made for another origin or RP ID", async () => {
    const authenticator = await registered();
    expect(await passkeys.verifySignIn(await signInWith(authenticator, { origin: "https://evil.example" }))).toBeNull();
    expect(await passkeys.verifySignIn(await signInWith(authenticator, { rpId: "evil.example" }))).toBeNull();
  });

  it("refuses a replayed sign-in: each challenge works once", async () => {
    const authenticator = await registered();
    const response = await signInWith(authenticator);
    expect(await passkeys.verifySignIn(response)).toBe(1);
    expect(await passkeys.verifySignIn(response)).toBeNull();
  });

  it("refuses a replayed registration", async () => {
    const options = await passkeys.registrationOptions(AARON);
    const response = createSoftAuthenticator().register({ challenge: options.challenge, origin: RP.origin, rpId: RP.id });
    expect(await passkeys.register(1, response)).toBe(true);
    expect(await passkeys.register(1, response)).toBe(false);
  });

  it("refuses a registration challenge used to sign in, and the other way round", async () => {
    const authenticator = await registered();
    const registration = await passkeys.registrationOptions(AARON);
    expect(
      await passkeys.verifySignIn(
        authenticator.signIn({ challenge: registration.challenge, origin: RP.origin, rpId: RP.id })
      )
    ).toBeNull();
    const signIn = await passkeys.signInOptions();
    expect(
      await passkeys.register(
        1,
        createSoftAuthenticator().register({ challenge: signIn.challenge, origin: RP.origin, rpId: RP.id })
      )
    ).toBe(false);
  });

  it("refuses a challenge it never handed out", async () => {
    const authenticator = await registered();
    const response = authenticator.signIn({ challenge: "bm90LWEtY2hhbGxlbmdl", origin: RP.origin, rpId: RP.id });
    expect(await passkeys.verifySignIn(response)).toBeNull();
  });

  it("refuses a challenge after it expires", async () => {
    const authenticator = await registered();
    const { challenge } = await passkeys.signInOptions();
    now += 6 * 60 * 1000;
    expect(await passkeys.verifySignIn(authenticator.signIn({ challenge, origin: RP.origin, rpId: RP.id }))).toBeNull();
  });

  it("refuses a response with a tampered signature", async () => {
    const authenticator = await registered();
    const response = await signInWith(authenticator);
    const signature = Buffer.from(response.response.signature, "base64url");
    signature[signature.length - 1] ^= 0xff;
    const tampered = { ...response, response: { ...response.response, signature: signature.toString("base64url") } };
    expect(await passkeys.verifySignIn(tampered)).toBeNull();
  });

  it("refuses a response whose client data was changed after signing", async () => {
    const authenticator = await registered();
    const response = await signInWith(authenticator);
    const clientData = JSON.parse(Buffer.from(response.response.clientDataJSON, "base64url").toString());
    const changed = Buffer.from(JSON.stringify({ ...clientData, crossOrigin: true })).toString("base64url");
    expect(await passkeys.verifySignIn({ ...response, response: { ...response.response, clientDataJSON: changed } })).toBeNull();
  });

  it("refuses a signature counter that didn't go up, as from a cloned authenticator", async () => {
    const authenticator = await registered();
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBe(1);
    authenticator.counter -= 1;
    expect(await passkeys.verifySignIn(await signInWith(authenticator))).toBeNull();
  });

  it("refuses something that isn't a WebAuthn response", async () => {
    await registered();
    expect(await passkeys.verifySignIn({ id: "x" })).toBeNull();
    expect(await passkeys.verifySignIn(null)).toBeNull();
    expect(await passkeys.register(1, "nonsense")).toBe(false);
  });

  it("stores only public-key credentials", async () => {
    await registered();
    const columns = (sqlite.prepare("PRAGMA table_info(passkeys)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).toEqual([
      "credential_id",
      "user_id",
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
    old.exec(`CREATE TABLE owner_account (id INTEGER PRIMARY KEY CHECK (id = 1), username TEXT NOT NULL,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL, password_changed_at TEXT NOT NULL)`);
    old.exec("INSERT INTO owner_account VALUES (1, 'aaron', 'x', 'then', 'then')");
    old.exec(`CREATE TABLE owner_passkeys (credential_id TEXT PRIMARY KEY, public_key BLOB NOT NULL,
      counter INTEGER NOT NULL, transports TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT)`);
    const insert = old.prepare("INSERT INTO owner_passkeys VALUES (?, x'00', 0, '[]', ?, NULL)");
    insert.run("phone", "2026-11-02T00:00:00.000Z");
    insert.run("laptop", "2026-11-01T00:00:00.000Z");
    const upgraded = openPasskeys(old, { relyingParty: relyingPartyFor(RP.origin) });
    expect(upgraded.list(1).map((p) => [p.id, p.name])).toEqual([
      ["laptop", "Passkey 1"],
      ["phone", "Passkey 2"],
    ]);
    old.close();
  });

  it("gives a new passkey a name no other passkey has", async () => {
    const first = await registered();
    await registered();
    passkeys.remove(1, first.credentialId);
    await registered();
    expect(passkeys.list(1).map((p) => p.name)).toEqual(["Passkey 2", "Passkey 3"]);
  });

  it("renames and removes a passkey; a removed one no longer signs in", async () => {
    const laptop = await registered();
    const phone = await registered();
    expect(passkeys.rename(1, laptop.credentialId, "  Work laptop  ")).toBe(true);
    expect(passkeys.list(1).map((p) => p.name)).toEqual(["Work laptop", "Passkey 2"]);
    expect(passkeys.remove(1, laptop.credentialId)).toBe(true);
    expect(await passkeys.verifySignIn(await signInWith(laptop))).toBeNull();
    expect(await passkeys.verifySignIn(await signInWith(phone))).toBe(1);
    expect(passkeys.rename(1, "unknown", "x")).toBe(false);
    expect(passkeys.remove(1, "unknown")).toBe(false);
  });

  it("confirms the owner with a fresh passkey answer, whose challenge can't be used to sign in", async () => {
    const authenticator = await registered();
    const confirm = await passkeys.confirmationOptions();
    const answer = authenticator.signIn({ challenge: confirm.challenge, origin: RP.origin, rpId: RP.id });
    expect(await passkeys.verifySignIn(answer)).toBeNull();
    const again = await passkeys.confirmationOptions();
    expect(
      await passkeys.verifyConfirmation(1, authenticator.signIn({ challenge: again.challenge, origin: RP.origin, rpId: RP.id }))
    ).toBe(true);
    expect(await passkeys.verifyConfirmation(1, await signInWith(authenticator))).toBe(false);
  });

  describe("each a User's (ADR-0021)", () => {
    beforeEach(() => addUser(BEA));

    async function registeredFor(user: { id: number; username: string }) {
      const authenticator = createSoftAuthenticator();
      const options = await passkeys.registrationOptions(user);
      expect(await passkeys.register(user.id, authenticator.register({ challenge: options.challenge, origin: RP.origin, rpId: RP.id }))).toBe(true);
      return { authenticator, options };
    }

    it("signs in as the User who registered it", async () => {
      const aarons = await registeredFor(AARON);
      const beas = await registeredFor(BEA);
      expect(await passkeys.verifySignIn(await signInWith(aarons.authenticator))).toBe(1);
      expect(await passkeys.verifySignIn(await signInWith(beas.authenticator))).toBe(2);
    });

    it("gives each User a user handle of their own, and excludes only their own passkeys", async () => {
      const aarons = await registeredFor(AARON);
      const beas = await registeredFor(BEA);
      expect(beas.options.user.id).not.toBe(aarons.options.user.id);
      expect(beas.options.excludeCredentials).toEqual([]);
      const next = await passkeys.registrationOptions(BEA);
      expect(next.user.id).toBe(beas.options.user.id);
      expect(next.excludeCredentials?.map((c) => c.id)).toEqual([beas.authenticator.credentialId]);
    });

    it("lists, names, renames and removes only the User's own", async () => {
      const aarons = await registeredFor(AARON);
      await registeredFor(BEA);
      expect(passkeys.list(2).map((p) => p.name)).toEqual(["Passkey 1"]);
      expect(passkeys.rename(2, aarons.authenticator.credentialId, "Mine now")).toBe(false);
      expect(passkeys.remove(2, aarons.authenticator.credentialId)).toBe(false);
      expect(passkeys.list(1).map((p) => p.name)).toEqual(["Passkey 1"]);
    });

    it("confirms a User only with one of their own passkeys", async () => {
      const aarons = await registeredFor(AARON);
      const confirm = await passkeys.confirmationOptions();
      const answer = aarons.authenticator.signIn({ challenge: confirm.challenge, origin: RP.origin, rpId: RP.id });
      expect(await passkeys.verifyConfirmation(2, answer)).toBe(false);
      expect(await passkeys.verifyConfirmation(1, answer)).toBe(true);
    });
  });

  it("offers nothing when the web origin can't use passkeys", async () => {
    const plain = openPasskeys(sqlite, { relyingParty: relyingPartyFor("http://192.168.1.20:3000") });
    expect(plain.status()).toMatchObject({ available: false, registered: false, origin: "http://192.168.1.20:3000" });
    await expect(plain.registrationOptions(AARON)).rejects.toBeInstanceOf(PasskeysUnavailableError);
    await expect(plain.signInOptions()).rejects.toBeInstanceOf(PasskeysUnavailableError);
  });
});
