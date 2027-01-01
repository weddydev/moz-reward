import { z } from "zod";
import { INVITE_TOKEN_SHAPE } from "@/lib/staff-invite";
import { refineStepUpProof, stepUpProofFields } from "@/lib/step-up-proof";

/**
 * Inputs of the Staff page and the invite page (P2-04): strict objects, ids lower-cased. The shop is always an
 * input checked against the session (requireShopRole(['owner'])); team rows and invites are named by their own
 * id and looked up inside that shop only. The per-award limit's upper bound is the platform cap, checked by the
 * service (award_cap(), it can change); here only the type and a sane ceiling.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());
const limit = z.number().int().min(1).max(1_000_000);

export const STAFF_EMAIL_MAX = 254;

export const inviteInput = z
  .object({
    shopId: uuid,
    email: z
      .string()
      .trim()
      .max(STAFF_EMAIL_MAX)
      .pipe(z.email())
      .transform((e) => e.toLowerCase()),
    role: z.enum(["owner", "staff"]),
    perAwardLimit: limit.nullable(),
    canRevealPhone: z.boolean(),
  })
  .strict();

export const inviteIdInput = z.object({ shopId: uuid, inviteId: uuid }).strict();
export const memberIdInput = z.object({ shopId: uuid, staffId: uuid }).strict();

export const updateMemberInput = z
  .object({
    shopId: uuid,
    staffId: uuid,
    perAwardLimit: limit,
    canRevealPhone: z.boolean(),
    /** P3-04: "Can manage offers" (left as it is when not sent). */
    canManageOffers: z.boolean().optional(),
  })
  .strict();

export const roleInput = z
  .object({
    shopId: uuid,
    staffId: uuid,
    role: z.enum(["owner", "staff"]),
    perAwardLimit: limit.nullable(),
  })
  .strict();

/**
 * What the owner confirms: a change of who owns the shop, or letting staff see phone numbers (P5-14). A code given for
 * one never does the other. Not sent (a page opened before this release): the owner role, as it was then.
 */
const TEAM_PURPOSES = ["staff-role", "staff-reveal"] as const;
export type TeamStepUpPurpose = (typeof TEAM_PURPOSES)[number];

export const stepUpInput = z
  .object({
    shopId: uuid,
    purpose: z.enum(TEAM_PURPOSES).default("staff-role"),
    ...stepUpProofFields,
  })
  .strict()
  .superRefine(refineStepUpProof);

const token = z.string().regex(INVITE_TOKEN_SHAPE, "This invite link isn't valid.");
export const inviteTokenInput = z.object({ token }).strict();
export const inviteAccountInput = z
  .object({
    token,
    name: z.string().trim().min(1).max(80),
    // Length rules (12–128) and the breach check run in the service, with their own messages.
    password: z.string().max(256),
  })
  .strict();

export const shopOnlyInput = z.object({ shopId: uuid }).strict();
export const emptyInput = z.object({}).strict();
