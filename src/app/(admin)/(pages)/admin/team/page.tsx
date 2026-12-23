import { TeamBoard } from "@/features/admin/team/TeamBoard";
import { teamInviteView, teamMembersView } from "@/features/admin/team/view";
import { gateAdminRoute } from "@/server/portal/gate";
import { readAdminTeamPage } from "@/server/services/admin-team";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Team" };
export const dynamic = "force-dynamic";

/**
 * Team (P2-15, PRODUCT §2 + §16; plan docs/phases/P2-15-plan.md §2, §10): admin owner only (route gate, the
 * service's check, then the definer and RLS). Every admin with their role and second factor, the open invites, and
 * the owner's changes: invite, re-send, revoke, role change, removal, second-factor reset and password link, each but revoking
 * behind a fresh step-up bound to that change. One audited read.
 */
export default async function AdminTeamPage(): Promise<React.JSX.Element> {
  const { scope } = await gateAdminRoute("/admin/team");
  const team = await readAdminTeamPage(scope);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-h1">Team</h1>
        <p className="text-body text-ink-2">
          Admins, their roles and two-step verification. Only admin owners see this page.
        </p>
      </div>
      <TeamBoard
        members={teamMembersView(team.members, scope.userId, team.passwordLinks)}
        invites={team.invites.map(teamInviteView)}
      />
    </div>
  );
}
