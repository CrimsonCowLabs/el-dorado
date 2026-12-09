// Passkeys for the Owner Account (#18, ADR-0016): the default way to sign in, with the password
// as the fallback. A passkey alone is enough. Verification is @simplewebauthn/server's; this
// module decides the relying party, keeps the public-key credentials in terminal.db, and keeps
// each challenge it hands out until it is used once or expires.
import Database from "better-sqlite3";
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";

/** Shown by the browser beside the username when it offers or saves a passkey. */
const RP_NAME = "El Dorado";
/** How long a challenge can be answered, and the browser's own timeout for the ceremony. */
export const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** At most this many unanswered challenges are kept; the oldest goes first. Asking for a sign-in
 * challenge needs no Web Session, so this bounds what repeated asking can hold in memory. */
export const DEFAULT_MAX_PENDING_CHALLENGES = 200;

// Only public-key credentials: a passkey's private key never leaves the owner's device. The
// user handle is the one WebAuthn user id every passkey is registered under; with
// excludeCredentials, a device that already holds one of them refuses to register a second.
export const PASSKEY_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS owner_passkeys (
  credential_id TEXT PRIMARY KEY,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  name TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS owner_passkey_user (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  user_handle TEXT NOT NULL
);
`;

export type RelyingParty =
  | { available: true; id: string; origin: string }
  | { available: false; origin: string; reason: string };

/**
 * The relying party for the configured web origin (WEB_ORIGIN): its host name is the RP ID and
 * the origin itself the only origin a passkey response may come from. Browsers allow passkeys
 * only in a secure context (HTTPS, or localhost) and never tie one to an IP address, so those
 * origins get the reason passkeys can't work there instead.
 */
export function relyingPartyFor(webOrigin: string): RelyingParty {
  let url: URL;
  try {
    url = new URL(webOrigin);
  } catch {
    return { available: false, origin: webOrigin, reason: "The web origin (WEB_ORIGIN) isn't a valid URL." };
  }
  const origin = url.origin;
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  if (isIP(host)) {
    return {
      available: false,
      origin,
      reason: "A passkey can't be tied to an IP address. Open El Dorado at a domain name over HTTPS to use one.",
    };
  }
  const localhost = host === "localhost" || host.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localhost)) {
    return {
      available: false,
      origin,
      reason: "Passkeys need HTTPS (or localhost), and El Dorado is served over plain HTTP.",
    };
  }
  return { available: true, id: host, origin };
}

/** Thrown when asked for options while the web origin can't use passkeys. */
export class PasskeysUnavailableError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "PasskeysUnavailableError";
  }
}

export interface PasskeyStatus {
  /** Whether passkeys can work at the configured web origin. */
  available: boolean;
  /** The configured web origin: the only one a passkey works at. */
  origin: string;
  /** Why passkeys can't work there, when they can't. */
  reason?: string;
  /** Whether at least one passkey is registered. */
  registered: boolean;
}

/** A registered passkey as Settings lists it (#19): never its public key or counter. */
export interface PasskeySummary {
  /** The credential id, which names the passkey to rename or remove. */
  id: string;
  name: string;
  addedAt: string;
  lastUsedAt: string | null;
}

export const MAX_PASSKEY_NAME_LENGTH = 64;

/** Why a passkey can't take this name, or null when it can. The name is trimmed. */
export function passkeyNameProblem(name: unknown): string | null {
  if (typeof name !== "string" || !name.trim()) return "Enter a name for the passkey.";
  if (name.trim().length > MAX_PASSKEY_NAME_LENGTH) return `Use a name of at most ${MAX_PASSKEY_NAME_LENGTH} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Use a name without control characters.";
  return null;
}

export interface Passkeys {
  status(): PasskeyStatus;
  /** Options for navigator.credentials.create(), to register one more passkey for the owner. */
  registrationOptions(username: string): Promise<PublicKeyCredentialCreationOptionsJSON>;
  /** Verifies a registration response and keeps its public key. False when it is refused. */
  register(response: unknown): Promise<boolean>;
  /** Options for navigator.credentials.get(). Discoverable: no credential ids are listed. */
  signInOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** True only for a fresh, correctly signed answer to a sign-in challenge from a registered
   * passkey; its signature counter is then stored. */
  verifySignIn(response: unknown): Promise<boolean>;
  /** Options for navigator.credentials.get() when a signed-in owner confirms it is them (#19),
   * as before changing the password. Its challenge answers only verifyConfirmation. */
  confirmationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** Like verifySignIn, for a challenge from confirmationOptions: a fresh passkey sign-in. */
  verifyConfirmation(response: unknown): Promise<boolean>;
  /** Every registered passkey, oldest first. */
  list(): PasskeySummary[];
  /** Renames a passkey (see passkeyNameProblem); false when there is no such passkey. */
  rename(id: string, name: string): boolean;
  /** Removes a passkey, so it can no longer sign in; false when there is no such passkey. */
  remove(id: string): boolean;
}

type ChallengeKind = "registration" | "sign-in" | "confirmation";
type AuthenticationKind = Exclude<ChallengeKind, "registration">;

/** Challenges handed out and not yet answered. Each is taken (and so usable) at most once. */
function challengeBook({ ttlMs, max, now }: { ttlMs: number; max: number; now: () => number }) {
  const pending = new Map<string, { kind: ChallengeKind; expiresAt: number }>();
  return {
    add(kind: ChallengeKind, challenge: string) {
      for (const [key, entry] of pending) if (entry.expiresAt <= now()) pending.delete(key);
      while (pending.size >= max) pending.delete(pending.keys().next().value!);
      pending.set(challenge, { kind, expiresAt: now() + ttlMs });
    },
    take(kind: ChallengeKind, challenge: string): boolean {
      const entry = pending.get(challenge);
      if (!entry || entry.kind !== kind) return false;
      pending.delete(challenge);
      return entry.expiresAt > now();
    },
  };
}

export function openPasskeys(
  db: Database.Database,
  {
    relyingParty,
    now = Date.now,
    challengeTtlMs = DEFAULT_CHALLENGE_TTL_MS,
    maxPendingChallenges = DEFAULT_MAX_PENDING_CHALLENGES,
  }: { relyingParty: RelyingParty; now?: () => number; challengeTtlMs?: number; maxPendingChallenges?: number }
): Passkeys {
  db.exec(PASSKEY_TABLES_SQL);
  nameUnnamedPasskeys(db);

  const countPasskeys = db.prepare("SELECT COUNT(*) AS n FROM owner_passkeys");
  const listPasskeys = db.prepare("SELECT credential_id, transports FROM owner_passkeys");
  const getPasskey = db.prepare("SELECT credential_id, public_key, counter, transports FROM owner_passkeys WHERE credential_id = ?");
  const insertPasskey = db.prepare(
    "INSERT INTO owner_passkeys (credential_id, public_key, counter, transports, created_at, name) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const selectSummaries = db.prepare(
    "SELECT credential_id AS id, name, created_at AS addedAt, last_used_at AS lastUsedAt FROM owner_passkeys ORDER BY created_at, rowid"
  );
  const updateName = db.prepare("UPDATE owner_passkeys SET name = ? WHERE credential_id = ?");
  const deletePasskey = db.prepare("DELETE FROM owner_passkeys WHERE credential_id = ?");
  const updateCounter = db.prepare("UPDATE owner_passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?");
  const getUserHandle = db.prepare("SELECT user_handle FROM owner_passkey_user WHERE id = 1");
  const insertUserHandle = db.prepare("INSERT OR IGNORE INTO owner_passkey_user (id, user_handle) VALUES (1, ?)");

  type PasskeyRow = { credential_id: string; public_key: Buffer; counter: number; transports: string };
  const challenges = challengeBook({ ttlMs: challengeTtlMs, max: maxPendingChallenges, now });
  const isoNow = () => new Date(now()).toISOString();

  function relyingPartyOrThrow() {
    if (!relyingParty.available) throw new PasskeysUnavailableError(relyingParty.reason);
    return relyingParty;
  }

  function userHandle(): string {
    insertUserHandle.run(randomBytes(32).toString("base64url"));
    return (getUserHandle.get() as { user_handle: string }).user_handle;
  }

  return {
    status() {
      const registered = (countPasskeys.get() as { n: number }).n > 0;
      return relyingParty.available
        ? { available: true, origin: relyingParty.origin, registered }
        : { available: false, origin: relyingParty.origin, reason: relyingParty.reason, registered };
    },

    async registrationOptions(username) {
      const rp = relyingPartyOrThrow();
      const existing = listPasskeys.all() as { credential_id: string; transports: string }[];
      const options = await generateRegistrationOptions({
        rpName: RP_NAME,
        rpID: rp.id,
        userName: username,
        userID: new Uint8Array(Buffer.from(userHandle(), "base64url")),
        timeout: challengeTtlMs,
        attestationType: "none",
        excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: JSON.parse(p.transports) })),
        // A passkey alone signs in, so it must be discoverable and must verify the owner (a PIN,
        // fingerprint or face), not only show that someone touched the device.
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
      challenges.add("registration", options.challenge);
      return options;
    },

    async register(response) {
      if (!relyingParty.available) return false;
      try {
        const verification = await verifyRegistrationResponse({
          response: response as RegistrationResponseJSON,
          expectedChallenge: (challenge) => challenges.take("registration", challenge),
          expectedOrigin: relyingParty.origin,
          expectedRPID: relyingParty.id,
          requireUserVerification: true,
        });
        if (!verification.verified) return false;
        const { credential } = verification.registrationInfo;
        insertPasskey.run(
          credential.id,
          Buffer.from(credential.publicKey),
          credential.counter,
          JSON.stringify(credential.transports ?? []),
          isoNow(),
          nextDefaultName(db)
        );
        return true;
      } catch {
        // Malformed, refused by a check, or a credential id that is already registered.
        return false;
      }
    },

    signInOptions: () => authenticationOptions("sign-in"),
    verifySignIn: (response) => verifyAuthentication("sign-in", response),
    confirmationOptions: () => authenticationOptions("confirmation"),
    verifyConfirmation: (response) => verifyAuthentication("confirmation", response),

    list: () => selectSummaries.all() as PasskeySummary[],

    rename(id, name) {
      return updateName.run(name.trim(), id).changes > 0;
    },

    remove(id) {
      return deletePasskey.run(id).changes > 0;
    },
  };

  async function authenticationOptions(kind: AuthenticationKind) {
    const rp = relyingPartyOrThrow();
    const options = await generateAuthenticationOptions({
      rpID: rp.id,
      timeout: challengeTtlMs,
      userVerification: "required",
    });
    challenges.add(kind, options.challenge);
    return options;
  }

  async function verifyAuthentication(kind: AuthenticationKind, response: unknown): Promise<boolean> {
    if (!relyingParty.available) return false;
    const id = (response as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return false;
    const row = getPasskey.get(id) as PasskeyRow | undefined;
    if (!row) return false;
    try {
      const verification = await verifyAuthenticationResponse({
        response: response as AuthenticationResponseJSON,
        expectedChallenge: (challenge) => challenges.take(kind, challenge),
        expectedOrigin: relyingParty.origin,
        expectedRPID: relyingParty.id,
        credential: {
          id: row.credential_id,
          publicKey: new Uint8Array(row.public_key),
          counter: row.counter,
          transports: JSON.parse(row.transports),
        },
        requireUserVerification: true,
      });
      if (!verification.verified) return false;
      updateCounter.run(verification.authenticationInfo.newCounter, isoNow(), row.credential_id);
      return true;
    } catch {
      // Malformed, or refused by a check: the challenge, origin, RP ID, signature or counter.
      return false;
    }
  }
}

/** "Passkey N", for the first N past the number of passkeys that none is already called. */
function nextDefaultName(db: Database.Database): string {
  const names = (db.prepare("SELECT name FROM owner_passkeys WHERE name <> ''").all() as { name: string }[]).map(
    (r) => r.name
  );
  const taken = new Set(names);
  let n = names.length + 1;
  while (taken.has(`Passkey ${n}`)) n++;
  return `Passkey ${n}`;
}

/** Passkeys registered before #19 had no name: the column is added, and each gets a default
 * name in the order they were added. */
function nameUnnamedPasskeys(db: Database.Database) {
  const columns = db.prepare("PRAGMA table_info(owner_passkeys)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "name")) {
    db.exec("ALTER TABLE owner_passkeys ADD COLUMN name TEXT NOT NULL DEFAULT ''");
  }
  const setName = db.prepare("UPDATE owner_passkeys SET name = ? WHERE credential_id = ?");
  db.transaction(() => {
    const unnamed = db
      .prepare("SELECT credential_id FROM owner_passkeys WHERE name = '' ORDER BY created_at, rowid")
      .all() as { credential_id: string }[];
    for (const { credential_id } of unnamed) setName.run(nextDefaultName(db), credential_id);
  })();
}
