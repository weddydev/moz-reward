import "server-only";
import { cookies } from "next/headers";
import { PushRebind } from "@/features/notifications/PushRebind";
import { currentPrincipal } from "@/server/authz/principal";
import { cardOwnerTag } from "@/server/services/member-qr";
import { CardCacheGuard } from "./CardCacheGuard";

/**
 * Root layout part (streams after the shell), so on every page: tells the browser whose member card may stay cached,
 * and on a signed-in one ties this browser's push subscription to the session (P3-07 MUST 7; every page since P5-14:
 * whoever had the phone before must not go on getting pushes because the new person only opens admin or public pages).
 * It is the signed-in user's own subscription also while an admin views a shop. A team account whose second step is
 * still open isn't asked to re-bind here: the server would refuse, and on a refusal the browser drops its subscription
 * (`rebindPush`), so a team member would lose their own push just before entering their code. The price: the push of
 * whoever had the browser before stays until the second step is done, unless a member card or Wallet kept for that
 * person shows the change of hands first (`settlePush`, card-cache.ts). The rule itself is the server's
 * (`requirePushAccount`, push-actions.ts), which also refuses the accounts this can't tell from a customer's: a suspended or former member and
 * someone still enrolling have no active role on the principal, and looking their role up on every page isn't worth it.
 * A request without a session cookie costs no query. A failed session read keeps the cache (owner unknown: no guard).
 */
export async function CardOwnerGuard(): Promise<React.JSX.Element | null> {
  const jar = await cookies();
  if (!jar.getAll().some((c) => c.name.endsWith(".session_token"))) {
    return <CardCacheGuard owner={null} />;
  }
  let owner: string | null;
  let push = false;
  try {
    const p = await currentPrincipal();
    owner = p ? cardOwnerTag(p.userId) : null;
    push = p !== null && (p.mfaVerified || (p.adminRole === null && p.shopRoles.length === 0));
  } catch {
    return null;
  }
  return (
    <>
      <CardCacheGuard owner={owner} />
      {/* Keyed: a sign-in without a page load asks again for the new account. */}
      {push ? <PushRebind key={owner} /> : null}
    </>
  );
}
