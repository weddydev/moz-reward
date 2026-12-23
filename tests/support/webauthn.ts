import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers";
import { newId } from "@/lib/id";
import type { PasskeyAssertion } from "@/lib/step-up-proof";
import { testOwnerDb as db } from "@/server/db/client";
import { passkeys } from "@/server/db/schema";

/**
 * A software WebAuthn authenticator for integration tests (P5-07): a P-256 key whose COSE public key is stored as
 * the passkey plugin stores it (standard base64), and assertions signed exactly as a browser authenticator signs
 * them (authenticator data ‖ SHA-256(clientDataJSON), ECDSA-SHA256, DER). Flags and counter are the test's to set,
 * so user verification, counter regression and replays can be exercised.
 */

const b64url = (bytes: Uint8Array): string => isoBase64URL.fromBuffer(new Uint8Array(bytes));

export type SoftAuthenticator = {
  credentialID: string;
  /** The COSE public key, standard base64 (the plugin's `passkeys.public_key`). */
  publicKey: string;
  assert(input: {
    challenge: string;
    origin: string;
    rpID: string;
    counter: number;
    /** User verification (PIN/biometric) flag; default true. */
    uv?: boolean;
  }): PasskeyAssertion;
  /** What a browser sends to finish a registration (attestation format "none", user verified). */
  attest(input: { challenge: string; origin: string; rpID: string; counter?: number }): {
    id: string;
    rawId: string;
    type: "public-key";
    response: { clientDataJSON: string; attestationObject: string; transports: string[] };
    clientExtensionResults: Record<string, never>;
  };
};

export function softAuthenticator(): SoftAuthenticator {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const cose = new Map<number, number | Uint8Array>([
    [1, 2], // kty: EC2
    [3, -7], // alg: ES256
    [-1, 1], // crv: P-256
    [-2, isoBase64URL.toBuffer(jwk.x)],
    [-3, isoBase64URL.toBuffer(jwk.y)],
  ]);
  const rawId = randomBytes(16);
  const credentialID = b64url(rawId);
  return {
    credentialID,
    publicKey: Buffer.from(isoCBOR.encode(cose)).toString("base64"),
    attest({ challenge, origin, rpID, counter = 0 }) {
      const counterBytes = Buffer.alloc(4);
      counterBytes.writeUInt32BE(counter);
      const idLength = Buffer.alloc(2);
      idLength.writeUInt16BE(rawId.length);
      const authData = Buffer.concat([
        createHash("sha256").update(rpID).digest(),
        Buffer.from([0x01 | 0x04 | 0x40]), // UP, UV, attested credential data
        counterBytes,
        Buffer.alloc(16), // no AAGUID
        idLength,
        rawId,
        isoCBOR.encode(cose),
      ]);
      const attestation = new Map<string, string | Uint8Array | Map<string, never>>([
        ["fmt", "none"],
        ["attStmt", new Map<string, never>()],
        ["authData", new Uint8Array(authData)],
      ]);
      const clientData = Buffer.from(
        JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
      );
      return {
        id: credentialID,
        rawId: credentialID,
        type: "public-key",
        response: {
          clientDataJSON: b64url(clientData),
          attestationObject: b64url(isoCBOR.encode(attestation)),
          transports: ["internal"],
        },
        clientExtensionResults: {},
      };
    },
    assert({ challenge, origin, rpID, counter, uv = true }) {
      const counterBytes = Buffer.alloc(4);
      counterBytes.writeUInt32BE(counter);
      const flags = 0x01 | (uv ? 0x04 : 0); // UP, UV
      const authData = Buffer.concat([
        createHash("sha256").update(rpID).digest(),
        Buffer.from([flags]),
        counterBytes,
      ]);
      const clientData = Buffer.from(
        JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
      );
      const signature = sign(
        "sha256",
        Buffer.concat([authData, createHash("sha256").update(clientData).digest()]),
        privateKey,
      );
      return {
        id: credentialID,
        rawId: credentialID,
        type: "public-key",
        response: {
          clientDataJSON: b64url(clientData),
          authenticatorData: b64url(authData),
          signature: b64url(signature),
        },
      };
    },
  };
}

/** Stores `authenticator` as one of `userId`'s passkeys (as the plugin's registration would). */
export async function registerSoftPasskey(
  userId: string,
  authenticator: SoftAuthenticator,
  counter = 0,
): Promise<string> {
  const id = newId();
  await db().insert(passkeys).values({
    id,
    userId,
    name: "Soft authenticator",
    publicKey: authenticator.publicKey,
    credentialID: authenticator.credentialID,
    counter,
    deviceType: "singleDevice",
    backedUp: false,
    transports: "internal",
    createdAt: new Date(),
  });
  return id;
}
