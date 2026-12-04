import "server-only";
import type { AuthScope } from "@/server/authz/scope";
import { type AdminInvitePreview, previewAdminInvite } from "@/server/repos/admin-team";
import { type InvitePreview, previewInvite } from "@/server/repos/staff";

/**
 * Which invite a held token belongs to (P2-15, C-123): staff and admin invites share the token shape and the invite
 * page, and each token is unique random, so it is looked up in `staff_invites`, then in `admin_invites`. Null when
 * neither knows it.
 */
export type HeldInvite =
  | { source: "staff"; hash: string; preview: InvitePreview }
  | { source: "admin"; hash: string; preview: AdminInvitePreview };

export async function lookupInvite(scope: AuthScope, hash: string): Promise<HeldInvite | null> {
  const staff = await previewInvite(scope, hash);
  if (staff.status !== "unknown") return { source: "staff", hash, preview: staff };
  const admin = await previewAdminInvite(scope, hash);
  if (admin.status !== "unknown") return { source: "admin", hash, preview: admin };
  return null;
}
