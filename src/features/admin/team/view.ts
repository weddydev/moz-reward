import type { BadgeTone } from "@/components/ui/Badge";
import type { SelectOption } from "@/components/ui/Select";
import {
  ADMIN_ROLE_LABELS,
  ADMIN_TEAM_ROLES,
  type AdminInviteKind,
  type AdminTeamRole,
  adminRolePhrase,
} from "@/lib/admin-team";
import { formatDate, formatDateTime } from "@/lib/format-date";
import type { PasswordLink } from "@/lib/password-reset";
import { passwordLinkNote } from "../password-link/view";

/**
 * The admin Team page's words and rows (P2-15, plan docs/phases/P2-15-plan.md §2, §10). Pure, so the page's rules
 * (who gets which action, how a second factor and an invite read) are unit-tested without a browser. The page
 * turns the service's rows into these plain objects (dates as text) before they cross to the client.
 */

export const ROLE_OPTIONS: ReadonlyArray<SelectOption> = ADMIN_TEAM_ROLES.map((r) => ({
  value: r,
  label: ADMIN_ROLE_LABELS[r],
}));

/** Where you go when your own change ended your session (a self-demotion or self-removal). */
export const SIGNED_OUT_PATH = "/staff/sign-in";

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

export type TwoFactorView = { label: "On" | "Passkey" | "Off"; detail: string; tone: BadgeTone };

/** "On" with an authenticator app (what step-up needs), "Passkey" with only passkeys, "Off" with neither. */
export function twoFactorView({
  totp,
  passkeys,
}: {
  totp: boolean;
  passkeys: number;
}): TwoFactorView {
  if (totp) {
    return {
      label: "On",
      detail:
        passkeys > 0 ? `Authenticator app and ${plural(passkeys, "passkey")}` : "Authenticator app",
      tone: "open",
    };
  }
  if (passkeys > 0) {
    return {
      label: "Passkey",
      detail: `${plural(passkeys, "passkey")}, no authenticator app`,
      tone: "neutral",
    };
  }
  return { label: "Off", detail: "Not set up", tone: "warning" };
}

type MemberIn = {
  userId: string;
  name: string;
  email: string;
  role: AdminTeamRole;
  active: boolean;
  totp: boolean;
  passkeys: number;
  addedAt: Date;
  invitedByName: string | null;
  /** P5-07: the sealed break-glass owner (absent = false). */
  breakGlass?: boolean;
};

export type TeamMemberView = {
  userId: string;
  name: string;
  email: string;
  role: AdminTeamRole;
  roleLabel: string;
  active: boolean;
  /** This row is the signed-in owner. */
  self: boolean;
  twoFactor: TwoFactorView;
  added: string;
  invitedBy: string | null;
  /** P5-07 (plan row 7): the sealed break-glass owner: listed, never managed here (CLI only). */
  breakGlass: boolean;
  /** What the page offers on this admin (the service and the database check again). */
  can: { role: boolean; remove: boolean; reset: boolean; passwordLink: boolean };
  /** P5-14: how the last password link an admin owner sent them stands. */
  passwordLink: string | null;
};

/**
 * Active admins first (in the definer's order), removed ones after them. A removed admin has no actions: they come
 * back only through a new invite. Nobody resets their own second factor or sends themself a password link (another
 * owner does). The break-glass owner
 * has no actions either (P5-07: sealed; the break-glass CLI manages it).
 */
export function teamMembersView(
  members: ReadonlyArray<MemberIn>,
  selfId: string,
  passwordLinks: ReadonlyMap<string, PasswordLink> = new Map(),
  now = new Date(),
): TeamMemberView[] {
  const rows = members.map((m) => ({
    userId: m.userId,
    name: m.name,
    email: m.email,
    role: m.role,
    roleLabel: ADMIN_ROLE_LABELS[m.role],
    active: m.active,
    self: m.userId === selfId,
    twoFactor: twoFactorView(m),
    added: formatDate(m.addedAt),
    invitedBy: m.invitedByName,
    breakGlass: m.breakGlass === true,
    can: m.breakGlass
      ? { role: false, remove: false, reset: false, passwordLink: false }
      : {
          role: m.active,
          remove: m.active,
          reset: m.active && m.userId !== selfId,
          passwordLink: m.active && m.userId !== selfId,
        },
    passwordLink: m.active ? passwordLinkNote(passwordLinks.get(m.userId), now) : null,
  }));
  return [...rows.filter((r) => r.active), ...rows.filter((r) => !r.active)];
}

type InviteIn = {
  id: string;
  email: string;
  role: AdminTeamRole;
  kind: AdminInviteKind;
  expiresAt: Date;
  createdAt: Date;
  expired: boolean;
};

export type TeamInviteView = {
  id: string;
  email: string;
  roleLabel: string;
  kindLabel: string;
  status: { label: string; tone: BadgeTone };
  /** When it was first sent ("Invited 4 Dec 2026"); `send_count` also counts the stored hash, so it isn't shown. */
  invited: string;
};

export function teamInviteView(i: InviteIn): TeamInviteView {
  return {
    id: i.id,
    email: i.email,
    roleLabel: ADMIN_ROLE_LABELS[i.role],
    kindLabel: i.kind === "reenrol" ? "Re-enrolment" : "Invite",
    status: i.expired
      ? { label: "Expired", tone: "closed" }
      : { label: `Expires ${formatDateTime(i.expiresAt)}`, tone: "open" },
    invited: `Invited ${formatDate(i.createdAt)}`,
  };
}

/** One change waiting for its step-up: the same object the step-up action binds its grant to. */
export type TeamChange =
  | { action: "invite"; email: string; role: AdminTeamRole }
  | { action: "resend"; inviteId: string }
  | { action: "role"; userId: string; role: AdminTeamRole }
  | { action: "remove"; userId: string }
  | { action: "reset"; userId: string };

/** The "confirm it's you" dialog's words for one change; `name` is the admin it is about (unused for invites). */
export function stepUpCopy(
  c: TeamChange,
  name: string,
): { description: string; confirm: string; destructive: boolean } {
  const code = "Enter the code from your authenticator app.";
  switch (c.action) {
    case "invite":
      return {
        description: `Inviting ${c.email} as ${adminRolePhrase(c.role)} gives them access to the admin console. ${code}`,
        confirm: "Confirm and invite",
        destructive: false,
      };
    case "resend":
      return {
        description: `A new link replaces the old one and the invite gets its full time again. ${code}`,
        confirm: "Confirm and resend",
        destructive: false,
      };
    case "role":
      return {
        description: `Changing ${name}'s role to ${ADMIN_ROLE_LABELS[c.role]} signs them out everywhere. ${code}`,
        confirm: "Confirm and change",
        destructive: false,
      };
    case "remove":
      return {
        description: `${name} loses access to the admin console and is signed out everywhere. ${code}`,
        confirm: "Confirm and remove",
        destructive: true,
      };
    case "reset":
      return {
        description: `${name}'s authenticator app and passkeys stop working and they're signed out. They get a link to set them up again. ${code}`,
        confirm: "Confirm and reset",
        destructive: true,
      };
  }
}

/** What the toast says once a change is saved. Mail goes through the outbox, so invites are "queued". */
export function teamSuccessMessage(c: TeamChange, name: string): string {
  switch (c.action) {
    case "invite":
      return `Invite queued for ${c.email}. It goes out in a moment.`;
    case "resend":
      return "A new link is queued. The old one no longer works.";
    case "role":
      return `${name} is now ${ADMIN_ROLE_LABELS[c.role]}. They've been signed out.`;
    case "remove":
      return `${name} was removed from the team.`;
    case "reset":
      return `${name}'s two-step verification was reset. A link to set it up again is queued.`;
  }
}
