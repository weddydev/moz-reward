import "server-only";
import { z } from "zod";
import {
  ADMIN_OWNER_ALERTS,
  ADMIN_ROLE_LABELS,
  ADMIN_TEAM_ROLES,
  type AdminOwnerAlert,
  adminRolePhrase,
} from "@/lib/admin-team";
import { defineEmailTemplate, link, name } from "../define";
import { Cta, Para, Rule } from "../layout";

/**
 * Admin team mail (P2-15; plan §2, design check MEDIUM 9): the invite, the re-enrolment link after a second-factor
 * reset, and the notices to the admin a change is about and to the other owners. All `security_notice` (critical:
 * never dropped or delayed). The invite and re-enrolment links carry a single-use token: never log them.
 */

const role = z.enum(ADMIN_TEAM_ROLES);

export const adminInvite = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  secretLink: true,
  personal: ["inviterName"],
  props: z.object({ url: link, role, inviterName: name }).strict(),
  subject: () => "You're invited to the Moz Rewards admin team",
  preview: (p) =>
    `${p.inviterName} invited you as ${adminRolePhrase(p.role)}. The link works once and expires in 72 hours.`,
  heading: () => "Join the Moz Rewards admin team",
  reason: "An admin owner of Moz Rewards invited this address to the admin team.",
  Content: (p) => (
    <>
      <Para>
        {p.inviterName} invited you to the Moz Rewards admin team as {adminRolePhrase(p.role)}.
        You&apos;ll set a password if you don&apos;t have one, and turn on two-step verification
        with an authenticator app.
      </Para>
      <Cta
        href={p.url}
        label="Accept the invite"
        note="Or copy this link into your browser. It works once and expires in 72 hours:"
      />
      <Rule />
      <Para small>
        Not expecting this? You can ignore this email. Nobody joins without the link.
      </Para>
    </>
  ),
});

export const adminSecondFactorReset = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  secretLink: true,
  personal: [],
  props: z.object({ url: link }).strict(),
  subject: () => "Set up two-step verification for Moz Rewards again",
  preview: () => "An admin owner reset your two-step verification. The link expires in 24 hours.",
  heading: () => "Your two-step verification was reset",
  reason: "This is a security notice about your Moz Rewards admin account.",
  Content: (p) => (
    <>
      <Para>
        An admin owner reset the two-step verification on your Moz Rewards admin account, and signed
        you out everywhere. Sign in with your password, then set up your authenticator app again.
      </Para>
      <Cta
        href={p.url}
        label="Set up two-step verification"
        note="Or copy this link into your browser. It works once and expires in 24 hours:"
      />
      <Rule />
      <Para small>
        If you didn&apos;t expect this, reply to this email straight away and don&apos;t use the
        link.
      </Para>
    </>
  ),
});

export const adminRoleChanged = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({ role }).strict(),
  subject: () => "Your Moz Rewards admin role has changed",
  preview: (p) => `You're now ${adminRolePhrase(p.role)} on the admin team.`,
  heading: () => "Your admin role has changed",
  reason: "This is a security notice about your Moz Rewards admin account.",
  Content: (p) => (
    <>
      <Para>
        An admin owner changed your role on the Moz Rewards admin team to{" "}
        {ADMIN_ROLE_LABELS[p.role]}. You&apos;ve been signed out; sign in again to carry on.
      </Para>
      <Para small>If this looks wrong, reply to this email.</Para>
    </>
  ),
});

export const adminRemoved = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({}).strict(),
  subject: () => "You've been removed from the Moz Rewards admin team",
  preview: () => "You can no longer sign in to the admin console.",
  heading: () => "You've been removed from the admin team",
  reason: "This is a security notice about your Moz Rewards admin account.",
  Content: () => (
    <>
      <Para>
        An admin owner removed you from the Moz Rewards admin team, so you can no longer sign in to
        the admin console. You&apos;ve been signed out everywhere.
      </Para>
      <Para small>If this looks wrong, reply to this email.</Para>
    </>
  ),
});

const ALERT = {
  owner_invited: {
    subject: "A new admin owner was invited to Moz Rewards",
    line: "An admin owner invited someone to the admin team as an Owner.",
  },
  second_factor_reset: {
    subject: "An admin's two-step verification was reset",
    line: "An admin owner reset another admin's two-step verification and sent them a link to set it up again.",
  },
  staff_second_factor_reset: {
    subject: "A shop team member's two-step verification was reset",
    line: "An admin owner reset the two-step verification of someone on a shop's team, after checking who they are, and sent them a link to set it up again.",
  },
  password_reset: {
    subject: "An admin's password was changed with an emailed link",
    line: "An admin chose a new password with a link that an admin owner sent to their email address. They were signed out everywhere, and their two-step verification is unchanged.",
  },
  owner_promoted: {
    subject: "An admin was made an owner of Moz Rewards",
    line: "An admin owner gave another admin the Owner role.",
  },
  owner_demoted: {
    subject: "An admin owner's role was changed",
    line: "An owner of the admin team was given another role, so they are no longer an Owner.",
  },
  owner_removed: {
    subject: "An admin owner was removed from Moz Rewards",
    line: "An owner was removed from the admin team and can no longer sign in to the admin console.",
  },
} as const satisfies Record<AdminOwnerAlert, { subject: string; line: string }>;

/** To every other active admin owner (design check MEDIUM 9): no names, the Team page has the detail. */
export const adminOwnerAlert = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({ event: z.enum(ADMIN_OWNER_ALERTS) }).strict(),
  subject: (p) => ALERT[p.event].subject,
  preview: (p) =>
    p.event === "staff_second_factor_reset"
      ? "Check the audit log if you weren't expecting it."
      : "Check the Team page if you weren't expecting it.",
  heading: (p) => ALERT[p.event].subject,
  reason: "You're an owner of the Moz Rewards admin team.",
  Content: (p) => (
    <>
      <Para>{ALERT[p.event].line}</Para>
      <Para>
        {p.event === "staff_second_factor_reset"
          ? "If you weren't expecting it, check the audit log and ask the other admin owner."
          : "If you weren't expecting it, check the Team page and the audit log."}
      </Para>
    </>
  ),
});
