import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { newId } from "@/lib/id";
import { hotp } from "@/server/auth/totp";
import { testOwnerDb as db } from "@/server/db/client";
import { twoFactors } from "@/server/db/schema";
import { env } from "@/server/env";

/**
 * Gives these users a verified authenticator app (TOTP) with a fresh secret, so a step-up checks a real code
 * (P2-12 authz matrix). Returns each user's plain secret, for `currentTotp`.
 */
export async function giveAuthenticators(userIds: readonly string[]): Promise<Map<string, string>> {
  const secrets = new Map<string, string>();
  for (const userId of userIds) {
    const plain = `authz-step-up-${newId()}`;
    secrets.set(userId, plain);
    const secret = await symmetricEncrypt({ key: env().AUTH_SECRET, data: plain });
    const [existing] = await db().select().from(twoFactors).where(eq(twoFactors.userId, userId));
    if (existing) {
      await db()
        .update(twoFactors)
        .set({ secret, verified: true })
        .where(eq(twoFactors.userId, userId));
    } else {
      await db().insert(twoFactors).values({ userId, secret, backupCodes: "[]", verified: true });
    }
  }
  return secrets;
}

/** The current 30-second code for a plain secret (a wrong one for an unknown user). */
export const currentTotp = (plain: string | undefined): string =>
  hotp(Buffer.from(plain ?? "none", "utf8"), Math.floor(Date.now() / 30_000));
