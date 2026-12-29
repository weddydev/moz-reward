import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { notOpenPath } from "@/lib/not-open";
import { currentPrincipal } from "@/server/authz/principal";
import { siteIsPrivate } from "@/server/security/site-access";

/**
 * W3: is this request a signed-out visitor's while production is private? For the public pages outside the portal
 * route table (`/s/[code]`, `/t/[id]`, `/join`); the portal's own go through `decideRouteGate`. Asked before any
 * shop data is read. The real principal decides, never a cookie being present.
 */
export const visitorShutOut = cache(
  async (): Promise<boolean> => siteIsPrivate() && (await currentPrincipal()) === null,
);

/** Sends that visitor to the closed page; the same answer whatever the address names. */
export async function closeToVisitors(returnTo: string): Promise<void> {
  if (await visitorShutOut()) redirect(notOpenPath(returnTo));
}
