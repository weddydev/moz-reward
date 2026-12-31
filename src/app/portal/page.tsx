import { redirect } from "next/navigation";
import { PORTAL_HOME, portalPathFor } from "@/features/portal/routes";
import { safeReturnTo } from "@/lib/return-to";
import { currentPrincipal } from "@/server/authz/principal";

/**
 * `/portal`: where a signed-in user lands when no page was asked for (C-02): admins in the admin portal, shop
 * staff in their dashboard, everyone else in the wallet; signed out → the customer sign-in. With `?returnTo=` (the
 * staff sign-in form): that page, unless it is in a portal they have no role in; signed out, that page's own gate
 * asks them to sign in. Navigation only: the target's gate decides. The proxy marks it `private, no-store`.
 */
export default async function PortalHome({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string | string[] }>;
}): Promise<never> {
  const raw = (await searchParams).returnTo;
  const asked = safeReturnTo(typeof raw === "string" ? raw : null, PORTAL_HOME);
  const p = await currentPrincipal();
  if (p) redirect(portalPathFor(p, asked));
  redirect(asked === PORTAL_HOME ? "/sign-in" : asked);
}
