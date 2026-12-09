// Test support only (left out of the build by tsconfig.json): a software authenticator that
// makes real WebAuthn registration and sign-in responses, signed with a real P-256 key, so the
// tests exercise @simplewebauthn/server's actual checks of challenge, origin, RP ID, signature
// and counter rather than a stand-in.
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");
const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest();

/** User present + user verified; with attested credential data for a registration. */
const FLAGS_UP_UV = 0x01 | 0x04;
const FLAG_AT = 0x40;

function counterBytes(counter: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(counter);
  return b;
}

export interface SoftAuthenticator {
  credentialId: string;
  /** The signature counter the next response carries. Tests may set it to replay an old one. */
  counter: number;
  register(opts: { challenge: string; origin: string; rpId: string }): RegistrationResponseJSON;
  signIn(opts: { challenge: string; origin: string; rpId: string }): AuthenticationResponseJSON;
}

export function createSoftAuthenticator(): SoftAuthenticator {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const credentialIdBytes = randomBytes(16);
  const credentialId = b64url(credentialIdBytes);

  function cosePublicKey(key: KeyObject): Uint8Array {
    const jwk = key.export({ format: "jwk" });
    return isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, Buffer.from(jwk.x!, "base64url")],
        [-3, Buffer.from(jwk.y!, "base64url")],
      ])
    );
  }

  function clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  const authenticator: SoftAuthenticator = {
    credentialId,
    counter: 1,

    register({ challenge, origin, rpId }) {
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(credentialIdBytes.length);
      const authData = Buffer.concat([
        sha256(rpId),
        Buffer.from([FLAGS_UP_UV | FLAG_AT]),
        counterBytes(authenticator.counter++),
        Buffer.alloc(16), // AAGUID
        idLength,
        credentialIdBytes,
        Buffer.from(cosePublicKey(publicKey)),
      ]);
      const attestationObject = isoCBOR.encode(
        new Map<string, string | Map<string, string> | Uint8Array>([
          ["fmt", "none"],
          ["attStmt", new Map<string, string>()],
          ["authData", authData],
        ])
      );
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientData("webauthn.create", challenge, origin)),
          attestationObject: b64url(attestationObject),
          transports: ["internal"],
        },
      };
    },

    signIn({ challenge, origin, rpId }) {
      const authData = Buffer.concat([sha256(rpId), Buffer.from([FLAGS_UP_UV]), counterBytes(authenticator.counter++)]);
      const clientDataJSON = clientData("webauthn.get", challenge, origin);
      const signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), privateKey);
      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64url(clientDataJSON),
          authenticatorData: b64url(authData),
          signature: b64url(signature),
        },
      };
    },
  };
  return authenticator;
}
