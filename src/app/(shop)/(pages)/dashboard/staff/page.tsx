import { StaffBoard } from "@/features/staff/StaffBoard";
import { gateShopRoute } from "@/server/portal/gate";
import { readStaffPage } from "@/server/services/staff";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Staff" };

/**
 * The shop's Staff page (P2-04, PRODUCT §14 Staff): owners only (the route's roles; the reads check again).
 * Team, invites waiting and deactivated members; every change runs through the staff actions.
 */
export default async function ShopStaffPage(): Promise<React.JSX.Element> {
  const { shopId, scope } = await gateShopRoute("/dashboard/staff");
  const page = await readStaffPage(scope);
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Staff</h1>
        <p className="text-body text-ink-2">Who can use your dashboard, and what they can do.</p>
      </div>
      <StaffBoard
        shopId={shopId}
        awardCapGold={page.awardCapGold}
        team={page.team.map((m) => ({
          staffId: m.staffId,
          name: m.name,
          email: m.email,
          role: m.role,
          active: m.active,
          perAwardLimit: m.perAwardLimit,
          canRevealPhone: m.canRevealPhone,
          isYou: m.userId === scope.userId,
        }))}
        invites={page.invites.map((i) => ({
          id: i.id,
          email: i.email,
          role: i.role,
          expiresAt: i.expiresAt.toISOString(),
          expired: i.expired,
        }))}
      />
    </div>
  );
}
