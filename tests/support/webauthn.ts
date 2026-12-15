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
  const credentialID = b64url(randomBytes(16));
  return {
    credentialID,
    publicKey: Buffer.from(isoCBOR.encode(cose)).toString("base64"),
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
        clientExtensionResults: {},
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
