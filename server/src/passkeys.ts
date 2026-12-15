// Passkeys (#18, ADR-0016): the default way to sign in, with the password as the fallback. A
// passkey alone is enough. Each belongs to a User (ADR-0021, #60), and signs in as them.
// Verification is @simplewebauthn/server's; this module decides the relying party, keeps the
// public-key credentials in terminal.db, and keeps each challenge it hands out until it is used
// once or expires.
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
import { migrateToUsers, type User } from "./users.js";

/** Shown by the browser beside the username when it offers or saves a passkey. */
const RP_NAME = "El Dorado";
/** How long a challenge can be answered, and the browser's own timeout for the ceremony. */
export const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** At most this many unanswered challenges are kept; the oldest goes first. Asking for a sign-in
 * challenge needs no Web Session, so this bounds what repeated asking can hold in memory. */
export const DEFAULT_MAX_PENDING_CHALLENGES = 200;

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
  /** `registered` is whether any User has a passkey: the sign-in page asks before it knows who. */
  status(): PasskeyStatus;
  /** Options for navigator.credentials.create(), to register one more passkey for the User. */
  registrationOptions(user: Pick<User, "id" | "username">): Promise<PublicKeyCredentialCreationOptionsJSON>;
  /** Verifies a registration response and keeps its public key as the User's. False when it is
   * refused. */
  register(userId: number, response: unknown): Promise<boolean>;
  /** Options for navigator.credentials.get(). Discoverable: no credential ids are listed. */
  signInOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** The id of the User whose passkey gave a fresh, correctly signed answer to a sign-in
   * challenge, whose signature counter is then stored; null for any other answer. */
  verifySignIn(response: unknown): Promise<number | null>;
  /** Options for navigator.credentials.get() when a signed-in User confirms it is them (#19),
   * as before changing the password. Its challenge answers only verifyConfirmation. */
  confirmationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  /** Like verifySignIn, for a challenge from confirmationOptions, and true only for one of this
   * User's passkeys: a fresh passkey sign-in as them. */
  verifyConfirmation(userId: number, response: unknown): Promise<boolean>;
  /** Every passkey of the User's, oldest first. */
  list(userId: number): PasskeySummary[];
  /** Renames one of the User's passkeys (see passkeyNameProblem); false when they have no such
   * passkey. */
  rename(userId: number, id: string, name: string): boolean;
  /** Removes one of the User's passkeys, so it can no longer sign in; false when they have no
   * such passkey. */
  remove(userId: number, id: string): boolean;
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
  migrateToUsers(db);
  nameUnnamedPasskeys(db);

  const countPasskeys = db.prepare("SELECT COUNT(*) AS n FROM passkeys");
  const listPasskeys = db.prepare("SELECT credential_id, transports FROM passkeys WHERE user_id = ?");
  const getPasskey = db.prepare("SELECT credential_id, user_id, public_key, counter, transports FROM passkeys WHERE credential_id = ?");
  const insertPasskey = db.prepare(
    "INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at, name) VALUES (?, ?, ?, ?, ?, ?, ?)"
  );
  const selectSummaries = db.prepare(
    "SELECT credential_id AS id, name, created_at AS addedAt, last_used_at AS lastUsedAt FROM passkeys WHERE user_id = ? ORDER BY created_at, rowid"
  );
  const updateName = db.prepare("UPDATE passkeys SET name = ? WHERE credential_id = ? AND user_id = ?");
  const deletePasskey = db.prepare("DELETE FROM passkeys WHERE credential_id = ? AND user_id = ?");
  const updateCounter = db.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE credential_id = ?");
  const getUserHandle = db.prepare("SELECT passkey_user_handle AS handle FROM users WHERE id = ?");
  const setUserHandle = db.prepare("UPDATE users SET passkey_user_handle = ? WHERE id = ? AND passkey_user_handle IS NULL");

  type PasskeyRow = { credential_id: string; user_id: number; public_key: Buffer; counter: number; transports: string };
  const challenges = challengeBook({ ttlMs: challengeTtlMs, max: maxPendingChallenges, now });
  const isoNow = () => new Date(now()).toISOString();

  function relyingPartyOrThrow() {
    if (!relyingParty.available) throw new PasskeysUnavailableError(relyingParty.reason);
    return relyingParty;
  }

  /** The WebAuthn user id the User's passkeys are registered under, made with their first. */
  function userHandle(userId: number): string {
    setUserHandle.run(randomBytes(32).toString("base64url"), userId);
    const row = getUserHandle.get(userId) as { handle: string | null } | undefined;
    if (!row?.handle) throw new Error("There is no such User.");
    return row.handle;
  }

  return {
    status() {
      const registered = (countPasskeys.get() as { n: number }).n > 0;
      return relyingParty.available
        ? { available: true, origin: relyingParty.origin, registered }
        : { available: false, origin: relyingParty.origin, reason: relyingParty.reason, registered };
    },

    async registrationOptions(user) {
      const rp = relyingPartyOrThrow();
      const existing = listPasskeys.all(user.id) as { credential_id: string; transports: string }[];
      const options = await generateRegistrationOptions({
        rpName: RP_NAME,
        rpID: rp.id,
        userName: user.username,
        userID: new Uint8Array(Buffer.from(userHandle(user.id), "base64url")),
        timeout: challengeTtlMs,
        attestationType: "none",
        excludeCredentials: existing.map((p) => ({ id: p.credential_id, transports: JSON.parse(p.transports) })),
        // A passkey alone signs in, so it must be discoverable and must verify the User (a PIN,
        // fingerprint or face), not only show that someone touched the device.
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
      challenges.add("registration", options.challenge);
      return options;
    },

    async register(userId, response) {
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
          userId,
          Buffer.from(credential.publicKey),
          credential.counter,
          JSON.stringify(credential.transports ?? []),
          isoNow(),
          nextDefaultName(db, userId)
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
    verifyConfirmation: async (userId, response) => (await verifyAuthentication("confirmation", response, userId)) === userId,

    list: (userId) => selectSummaries.all(userId) as PasskeySummary[],

    rename(userId, id, name) {
      return updateName.run(name.trim(), id, userId).changes > 0;
    },

    remove(userId, id) {
      return deletePasskey.run(id, userId).changes > 0;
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

  /** The passkey's User when the answer is good (and, given `userId`, the passkey is theirs). A
   * passkey of another User's is refused before its challenge is taken. */
  async function verifyAuthentication(kind: AuthenticationKind, response: unknown, userId?: number): Promise<number | null> {
    if (!relyingParty.available) return null;
    const id = (response as { id?: unknown } | null)?.id;
    if (typeof id !== "string") return null;
    const row = getPasskey.get(id) as PasskeyRow | undefined;
    if (!row || (userId !== undefined && row.user_id !== userId)) return null;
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
      if (!verification.verified) return null;
      updateCounter.run(verification.authenticationInfo.newCounter, isoNow(), row.credential_id);
      return row.user_id;
    } catch {
      // Malformed, or refused by a check: the challenge, origin, RP ID, signature or counter.
      return null;
    }
  }
}

/** "Passkey N", for the first N past the number of the User's passkeys that none of theirs is
 * already called. */
function nextDefaultName(db: Database.Database, userId: number): string {
  const names = (
    db.prepare("SELECT name FROM passkeys WHERE user_id = ? AND name <> ''").all(userId) as { name: string }[]
  ).map((r) => r.name);
  const taken = new Set(names);
  let n = names.length + 1;
  while (taken.has(`Passkey ${n}`)) n++;
  return `Passkey ${n}`;
}

/** Passkeys registered before #19 had no name (migrateToUsers keeps it empty): each gets a
 * default name in the order they were added. */
function nameUnnamedPasskeys(db: Database.Database) {
  const setName = db.prepare("UPDATE passkeys SET name = ? WHERE credential_id = ?");
  db.transaction(() => {
    const unnamed = db
      .prepare("SELECT credential_id, user_id FROM passkeys WHERE name = '' ORDER BY created_at, rowid")
      .all() as { credential_id: string; user_id: number }[];
    for (const { credential_id, user_id } of unnamed) setName.run(nextDefaultName(db, user_id), credential_id);
  })();
}
