import "server-only";
import { formatDate } from "@/lib/format-date";
import { listOwnPasskeys } from "@/server/auth/passkeys";
import { requireOwnSecurity } from "@/server/authz";
import { currentPrincipal } from "@/server/authz/principal";
import { isAppError } from "@/server/errors";
import { PasskeyManager } from "./PasskeyManager";

/**
 * Server part of the security page's passkeys (P5-07 plan row 6): the caller's own passkeys (no key material), and
 * whether they are an admin owner, who must keep one (HIGH-3: the last one can't be removed here; a lost device
 * goes through the admin 2FA reset). Only for an MFA session (`requireOwnSecurity`); otherwise nothing renders.
 */
export async function StaffPasskeys({
  required,
}: {
  /** Sent here by the admin gate (`?passkey=required`): the enrolment state. */
  required: boolean;
}): Promise<React.JSX.Element | null> {
  const principal = await currentPrincipal();
  let userId: string;
  try {
    ({
      scope: { userId },
    } = await requireOwnSecurity(principal));
  } catch (err) {
    if (isAppError(err)) return null;
    throw err;
  }
  const rows = await listOwnPasskeys(userId);
  return (
    <PasskeyManager
      required={required}
      adminOwner={principal?.adminRole === "owner"}
      passkeys={rows.map((r) => ({
        id: r.id,
        name: r.name,
        added: r.createdAt ? formatDate(r.createdAt) : null,
        synced: r.backedUp || r.deviceType === "multiDevice",
      }))}
    />
  );
}
