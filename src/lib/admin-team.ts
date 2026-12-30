/**
 * Admin team (P2-15, PRODUCT §2 + §16; plan docs/phases/P2-15-plan.md §1–2). Pure values shared by the Team page,
 * its actions and the service: the roles an owner may give, how long an invite lives, and the step-up targets.
 *
 * Step-up (design check MEDIUM 3): each team action has its own purpose, and its grant is bound to the exact target,
 * including the role, so a code typed to invite a support admin can't be spent on inviting an owner, and a code for
 * one admin's removal can't remove another.
 */
export const ADMIN_TEAM_ROLES = ["owner", "support", "moderator", "finance"] as const;
export type AdminTeamRole = (typeof ADMIN_TEAM_ROLES)[number];

export const ADMIN_ROLE_LABELS: Readonly<Record<AdminTeamRole, string>> = {
  owner: "Owner",
  support: "Support",
  moderator: "Moderator",
  finance: "Finance",
};

/** What every other admin owner is told about by email (MEDIUM 9; the last two: P5-14). */
export const ADMIN_OWNER_ALERTS = [
  "owner_invited",
  "second_factor_reset",
  "staff_second_factor_reset",
  "password_reset",
  "owner_promoted",
  "owner_demoted",
  "owner_removed",
] as const;
/** The alerts about an owner's own place on the team (job `admin-owner-changed`). */
export const ADMIN_OWNER_CHANGES = ["owner_promoted", "owner_demoted", "owner_removed"] as const;
export type AdminOwnerAlert = (typeof ADMIN_OWNER_ALERTS)[number];

/** Invite lives (design check MEDIUM 8): a `join` invite 72 h, a re-enrolment invite 24 h, from each (re-)send. */
export const ADMIN_INVITE_HOURS = { join: 72, reenrol: 24 } as const;
export type AdminInviteKind = keyof typeof ADMIN_INVITE_HOURS;

export const ADMIN_TEAM_STEP_UP = {
  invite: (emailKey: string, role: AdminTeamRole): string => `invite:${emailKey}:${role}`,
  resend: (inviteId: string): string => `resend:${inviteId}`,
  role: (userId: string, role: AdminTeamRole): string => `role:${userId}:${role}`,
  remove: (userId: string): string => `remove:${userId}`,
  reset: (userId: string): string => `2fa-reset:${userId}`,
} as const;

/** What a team step-up is for: one purpose per action, the target names the exact change (MEDIUM 3). */
export type AdminTeamStepUpFor =
  | { action: "invite"; emailKey: string; role: AdminTeamRole }
  | { action: "resend"; inviteId: string }
  | { action: "role"; userId: string; role: AdminTeamRole }
  | { action: "remove"; userId: string }
  | { action: "reset"; userId: string };

export type AdminTeamStepUpPurpose =
  "admin-invite" | "admin-role" | "admin-remove" | "admin-2fa-reset";

/** The step-up purpose and bound target of one team change (the grant key holds both). */
export function adminTeamStepUp(f: AdminTeamStepUpFor): {
  purpose: AdminTeamStepUpPurpose;
  teamTarget: string;
} {
  switch (f.action) {
    case "invite":
      return { purpose: "admin-invite", teamTarget: ADMIN_TEAM_STEP_UP.invite(f.emailKey, f.role) };
    case "resend":
      return { purpose: "admin-invite", teamTarget: ADMIN_TEAM_STEP_UP.resend(f.inviteId) };
    case "role":
      return { purpose: "admin-role", teamTarget: ADMIN_TEAM_STEP_UP.role(f.userId, f.role) };
    case "remove":
      return { purpose: "admin-remove", teamTarget: ADMIN_TEAM_STEP_UP.remove(f.userId) };
    case "reset":
      return { purpose: "admin-2fa-reset", teamTarget: ADMIN_TEAM_STEP_UP.reset(f.userId) };
  }
}

/** The invite email's and the invite page's words for a role ("as Support", "as an Owner"). */
export const adminRolePhrase = (role: AdminTeamRole): string =>
  role === "owner" ? "an Owner" : ADMIN_ROLE_LABELS[role];
