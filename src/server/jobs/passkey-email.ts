import "server-only";
import { systemScope } from "@/server/authz/scope";
import { sendTemplateFromJob } from "@/server/emails/send";
import { log } from "@/server/log";
import { userEmailById } from "@/server/repos/users";

const SCOPE = systemScope("job email:passkey-changed: read the account's address at send time");

/**
 * Job `email:passkey-changed` (P5-07, HIGH-3): the account's owner is told a passkey was added or removed. The
 * payload holds the user id only; the address is read here. A deleted account gets no mail (logged, not failed).
 */
export async function sendPasskeyChangedEmail(
  userId: string,
  change: "added" | "removed",
): Promise<void> {
  const email = await userEmailById(SCOPE, userId);
  if (!email) {
    log().warn({ job: "email:passkey-changed", userId }, "passkey email skipped: account gone");
    return;
  }
  await sendTemplateFromJob("passkey-changed", email, { change });
}
