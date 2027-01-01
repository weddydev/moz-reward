import { StaffBoard } from "@/features/staff/StaffBoard";
import { gateShopRoute } from "@/server/portal/gate";
import { readShopCountry } from "@/server/repos/shop-settings";
import { readPlanView } from "@/server/services/plan-guard";
import { readStaffPage } from "@/server/services/staff";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Staff" };

/**
 * The shop's Staff page (P2-04, PRODUCT §14 Staff): owners only (the route's roles; the reads check again).
 * Team, invites waiting and deactivated members; every change runs through the staff actions.
 */
export default async function ShopStaffPage(): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/staff");
  const [page, planView, country] = await Promise.all([
    readStaffPage(scope),
    readPlanView(scope),
    readShopCountry(scope),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Staff</h1>
        <p className="text-body text-ink-2">Who can use your dashboard, and what they can do.</p>
      </div>
      <StaffBoard
        shopId={shopId}
        awardCapGold={page.awardCapGold}
        country={country}
        planLocks={planView?.locks ?? { edit: null, invite: null }}
        team={page.team.map((m) => ({
          staffId: m.staffId,
          name: m.name,
          email: m.email,
          role: m.role,
          active: m.active,
          perAwardLimit: m.perAwardLimit,
          canRevealPhone: m.canRevealPhone,
          canManageOffers: m.canManageOffers,
          isYou: m.userId === scope.userId,
        }))}
        invites={page.invites.map((i) => ({
          id: i.id,
          kind: i.kind,
          email: i.email,
          role: i.role,
          canRevealPhone: i.canRevealPhone,
          expiresAt: i.expiresAt.toISOString(),
          expired: i.expired,
        }))}
      />
    </div>
  );
}
