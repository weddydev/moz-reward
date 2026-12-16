import { z } from "zod";
import { ADMIN_TEAM_ROLES } from "@/lib/admin-team";
import { refineStepUpProof, stepUpProofFields } from "@/lib/step-up-proof";

/**
 * Inputs of the admin Team actions (P2-15; plan docs/phases/P2-15-plan.md §1–2): strict objects, ids and addresses
 * lower-cased. The address is checked by shape here; the database's CHECK is the wall.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());
const role = z.enum(ADMIN_TEAM_ROLES);
const email = z
  .string()
  .trim()
  .max(254)
  .pipe(z.email())
  .transform((e) => e.toLowerCase());

export const adminInviteInput = z.object({ email, role }).strict();
export const adminInviteIdInput = z.object({ inviteId: uuid }).strict();
export const adminRoleInput = z.object({ userId: uuid, role }).strict();
export const adminUserInput = z.object({ userId: uuid }).strict();

/** What the code is typed for: the same purpose and target the change itself checks (design check MEDIUM 3). */
export const adminTeamStepUpInput = z
  .object({
    ...stepUpProofFields,
    for: z.discriminatedUnion("action", [
      z.object({ action: z.literal("invite"), email, role }).strict(),
      z.object({ action: z.literal("resend"), inviteId: uuid }).strict(),
      z.object({ action: z.literal("role"), userId: uuid, role }).strict(),
      z.object({ action: z.literal("remove"), userId: uuid }).strict(),
      z.object({ action: z.literal("reset"), userId: uuid }).strict(),
    ]),
  })
  .strict()
  .superRefine(refineStepUpProof);
