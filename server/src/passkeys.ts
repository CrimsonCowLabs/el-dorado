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
 * challenge needs no session, so this bounds what repeated asking can hold in memory. */
export const DEFAULT_MAX_PENDING_CHALLENGES = 200;

// Only public-key credentials: a passkey's private key never leaves the owner's device. The
// user handle is the one WebAuthn user id every passkey is registered under, so registering
// again on the same device replaces that device's passkey rather than adding a second.
export const PASSKEY_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS owner_passkeys (
  credential_id TEXT PRIMARY KEY,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT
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
}

type ChallengeKind = "registration" | "sign-in";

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

  const countPasskeys = db.prepare("SELECT COUNT(*) AS n FROM owner_passkeys");
  const listPasskeys = db.prepare("SELECT credential_id, transports FROM owner_passkeys");
  const getPasskey = db.prepare("SELECT credential_id, public_key, counter, transports FROM owner_passkeys WHERE credential_id = ?");
  const insertPasskey = db.prepare(
    "INSERT INTO owner_passkeys (credential_id, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?)"
  );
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
          isoNow()
        );
        return true;
      } catch {
        // Malformed, refused by a check, or a credential id that is already registered.
        return false;
      }
    },

    async signInOptions() {
      const rp = relyingPartyOrThrow();
      const options = await generateAuthenticationOptions({
        rpID: rp.id,
        timeout: challengeTtlMs,
        userVerification: "required",
      });
      challenges.add("sign-in", options.challenge);
      return options;
    },

    async verifySignIn(response) {
      if (!relyingParty.available) return false;
      const id = (response as { id?: unknown } | null)?.id;
      if (typeof id !== "string") return false;
      const row = getPasskey.get(id) as PasskeyRow | undefined;
      if (!row) return false;
      try {
        const verification = await verifyAuthenticationResponse({
          response: response as AuthenticationResponseJSON,
          expectedChallenge: (challenge) => challenges.take("sign-in", challenge),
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
    },
  };
}
