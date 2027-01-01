import "server-only";
import { z } from "zod";
import { PASSWORD_RESET_MAIL_REASONS, type PasswordResetMailReason } from "@/lib/password-reset";
import { defineEmailTemplate, fitSubject, link, name } from "../define";
import { Cta, Para, Rule } from "../layout";

/**
 * A forgotten password (P5-14, docs/plans/fu-A-pwreset.md rule 9): the link, why there is none, and who hears that a
 * password was changed. All `security_notice` (critical: never dropped or delayed). The link carries a single-use token
 * after its `#`: never log it.
 */
const REASON = "This is a security notice about your Moz Rewards account.";

export const passwordResetLink = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  secretLink: true,
  noTrackedLinks: true,
  personal: [],
  props: z.object({ url: link, minutes: z.number().int().positive() }).strict(),
  subject: () => "Choose a new password for Moz Rewards",
  preview: (p) => `The link works once, for ${String(p.minutes)} minutes.`,
  heading: () => "Choose a new password",
  reason: REASON,
  Content: (p) => (
    <>
      <Para>
        Someone asked for a new password for your Moz Rewards account. If it was you, choose one
        with this link. It signs you out everywhere.
      </Para>
      <Cta
        href={p.url}
        label="Choose a new password"
        note={`Or copy this link into your browser. It works once, for ${String(p.minutes)} minutes:`}
      />
      <Para>If this email came more than once, use the newest: only its link works.</Para>
      <Para>
        You&apos;ll still need your authenticator app or a backup code to sign in. Lost those too?
        Change your password first, then reply to this email: we can reset two-step verification 3
        days later.
      </Para>
      <Rule />
      <Para small>
        Not you? You can ignore this email: your password stays as it is. Never pass this link on.
      </Para>
    </>
  ),
});

const WHY: Record<PasswordResetMailReason, { why: string; next: string }> = {
  admin: {
    why: "Your account is on the Moz Rewards admin team, and an admin's password can't be changed from the sign-in page.",
    next: "Ask another admin owner to send you a link.",
  },
  two_step_recent: {
    why: "Your two-step verification was reset in the last 3 days. To keep your account safe, the password can't be changed by email at the same time.",
    next: "Ask for a link again once the 3 days are up.",
  },
  no_factor: {
    why: "Your account has no two-step verification, so a link sent to this mailbox would be the only thing protecting it.",
    next: "Joining a team? Open your invite again and finish setting up. Otherwise reply to this email and we'll help.",
  },
};

export const passwordResetRefused = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({ reason: z.enum(PASSWORD_RESET_MAIL_REASONS) }).strict(),
  subject: () => "We couldn't send you a password link",
  preview: () => "Your password hasn't changed. Here's what to do next.",
  heading: () => "We couldn't send you a password link",
  reason: REASON,
  Content: (p) => (
    <>
      <Para>Someone asked for a new password for your account. {WHY[p.reason].why}</Para>
      <Para>{WHY[p.reason].next}</Para>
      <Rule />
      <Para small>Not you? You can ignore this email: your password stays as it is.</Para>
    </>
  ),
});

export const passwordChanged = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({}).strict(),
  subject: () => "Your Moz Rewards password was changed",
  preview: () => "Not you? Reply to this email straight away.",
  heading: () => "Your password was changed",
  reason: REASON,
  Content: () => (
    <>
      <Para>
        Your password was changed with a link we emailed to you, and you were signed out everywhere.
        Sign in with your new password and the code from your app.
      </Para>
      <Para>
        Not you? Reply to this email straight away, and change the password of this email account:
        someone else may be reading it.
      </Para>
    </>
  ),
});

export const passwordChangedNotice = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: ["shopName", "firstName"],
  props: z.object({ shopName: name, firstName: name }).strict(),
  subject: (p) => fitSubject((n) => `A team member's password was changed at ${n}`, p.shopName),
  preview: () => "Check with them if you weren't expecting it.",
  heading: () => "A team member's password was changed",
  reason: "You're an owner of a shop on Moz Rewards.",
  Content: (p) => (
    <>
      <Para>
        {p.firstName}, who is on the team at {p.shopName}, chose a new password with a link sent to
        their own email address. They were signed out everywhere.
      </Para>
      <Para>
        Ask them about it, in person or by phone. If it wasn&apos;t them, or their phone was stolen,
        remove them from your team straight away and reply to this email.
      </Para>
    </>
  ),
});
