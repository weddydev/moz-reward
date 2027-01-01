import "server-only";
import { z } from "zod";
import { formatDate, formatTime } from "@/lib/format-date";
import { defineEmailTemplate, link, name } from "../define";
import { Cta, Para, Rule } from "../layout";
import { LOCKOUT_REASONS, type LockoutReason } from "../lockout-reasons";

/** Sign-in and account-security mail: the `critical` budget class, never dropped or delayed. */

const MAGIC_LINK_EXPIRY = "15 minutes";

/** Customer sign-in link (P0-06). The link carries a sign-in token: never log the rendered output. */
export const magicLink = defineEmailTemplate({
  kind: "transactional",
  budget: "sign_in_link",
  secretLink: true,
  personal: [],
  props: z.object({ url: link }).strict(),
  subject: () => "Your Moz Rewards sign-in link",
  preview: () =>
    `Your sign-in link for Moz Rewards. It works once and expires in ${MAGIC_LINK_EXPIRY}.`,
  heading: () => "Sign in to Moz Rewards",
  reason: "You asked to sign in to Moz Rewards.",
  Content: (p) => (
    <>
      <Para>
        Tap the button to sign in. The link works once and expires in {MAGIC_LINK_EXPIRY}.
      </Para>
      <Cta href={p.url} label="Sign in" />
      <Rule />
      <Para small>
        If you didn&apos;t ask for this, you can ignore this email. Nobody can sign in without the
        link.
      </Para>
    </>
  ),
});

/** Staff/admin lockout notice (P0-06, P0-19; SECURITY §2): reasons in lockout-reasons.ts. */

const LOCKOUT: Record<
  LockoutReason,
  { subject: string; preview: string; heading: string; lines: readonly string[] }
> = {
  password: {
    subject: "Several wrong passwords were tried on your Moz Rewards staff account",
    preview: "Your next sign-in will ask for a quick security check.",
    heading: "Several wrong passwords were tried",
    lines: [
      "Someone entered the wrong password for your staff account several times. Your next sign-in will ask for a quick security check, and the device that kept trying is paused for a while.",
      "If that was you, complete the check when you next sign in.",
      "If it wasn't you, your account is still protected by two-step verification. Change your password when you next sign in, and let your shop owner know.",
    ],
  },
  "second-factor": {
    subject: "Several wrong codes were tried on your Moz Rewards staff account",
    preview: "Code entry is paused for a few minutes.",
    heading: "Several wrong codes were tried",
    lines: [
      "Someone entered your password correctly, then the wrong two-step verification code several times, so we've paused code entry for a few minutes.",
      "If that was you, check that your phone sets its time automatically, wait a few minutes and try again.",
      "If it wasn't you, someone may know your password. Change it as soon as you can and let your shop owner know.",
    ],
  },
};

export const staffLockout = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({ reason: z.enum(LOCKOUT_REASONS) }).strict(),
  subject: (p) => LOCKOUT[p.reason].subject,
  preview: (p) => LOCKOUT[p.reason].preview,
  heading: (p) => LOCKOUT[p.reason].heading,
  reason: "This is a security notice about your Moz Rewards staff account.",
  Content: (p) => (
    <>
      {LOCKOUT[p.reason].lines.map((line) => (
        <Para key={line}>{line}</Para>
      ))}
    </>
  ),
});

/**
 * Sent when a staff invite gave an existing customer account a password (P2-04 design check HIGH 3): if it wasn't
 * them, they know at once. No link and no token.
 */
export const staffPasswordAdded = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: ["shopName"],
  props: z.object({ shopName: name }).strict(),
  subject: () => "A password was added to your Moz Rewards account",
  preview: () => "Your account will sign in with a password and an authenticator app.",
  heading: () => "A password was added to your Moz Rewards account",
  reason: "This is a security notice about your Moz Rewards account.",
  Content: (p) => (
    <>
      <Para>
        A password was set while you were joining {p.shopName}. Your account will sign in with a
        password and an authenticator app.
      </Para>
      <Para small>
        If this wasn&apos;t you, reply to this email straight away so we can lock the account.
      </Para>
    </>
  ),
});

/**
 * Account recovery (PRODUCT §16, P2-13): sent to the OLD address when two admins approved moving the account to
 * a new one. The change waits 72 h; the link cancels it. The new address is never shown.
 */
export const accountRecoveryNotice = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  secretLink: true,
  personal: [],
  props: z.object({ cancelUrl: link, changesAt: z.coerce.date() }).strict(),
  subject: () => "Your Moz Rewards account is moving to a new email address",
  preview: (p) => `This happens on ${formatDate(p.changesAt)} unless you cancel it.`,
  heading: () => "Your account is moving to a new email address",
  reason: "This is a security notice about your Moz Rewards account.",
  Content: (p) => (
    <>
      <Para>
        Someone asked our support team to move your Moz Rewards account to a new email address, and
        proved who they are. The change happens on {formatDate(p.changesAt)} at{" "}
        {formatTime(p.changesAt)} UK time.
      </Para>
      <Para>If that was you, you don&apos;t need to do anything.</Para>
      <Cta
        href={p.cancelUrl}
        label="It wasn't me: cancel the change"
        note="If it wasn't you, cancel it before then. Or copy this link into your browser:"
      />
    </>
  ),
});

/**
 * Account recovery (PRODUCT §16, P2-13 plan §4 [3]): sent to the NEW address when an admin opened a request to move
 * an account there. Approval waits until the link is used, so a mistyped or someone else's address never gets the
 * account. The link works once, for 72 hours.
 */
export const accountRecoveryConfirm = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  secretLink: true,
  personal: [],
  props: z.object({ url: link, expiresAt: z.coerce.date() }).strict(),
  subject: () => "Confirm your new Moz Rewards email address",
  preview: (p) => `The link works once, until ${formatDate(p.expiresAt)}.`,
  heading: () => "Confirm your new email address",
  reason: "Our support team was asked to move a Moz Rewards account to this email address.",
  Content: (p) => (
    <>
      <Para>
        You asked our support team to move your Moz Rewards account to this email address. Confirm
        it&apos;s yours with the button below. The link works once, until {formatDate(p.expiresAt)}{" "}
        at {formatTime(p.expiresAt)} UK time.
      </Para>
      <Cta href={p.url} label="Confirm this email address" />
      <Rule />
      <Para small>
        If you didn&apos;t ask for this, ignore this email: nothing moves to this address without
        it.
      </Para>
    </>
  ),
});

/**
 * Account recovery done (P2-13 plan §4 "Complete" [17] [24]): to the OLD address (the new one masked) and to the
 * NEW one, once the login email has changed.
 */
/**
 * P5-01 (plan §4 [6]): the customer changed the mobile number on their account from Me. A security notice to the
 * account's own address (the number is a recovery fact); the number itself is never in the mail.
 */
export const accountPhoneChanged = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({ changedOn: z.coerce.date() }).strict(),
  subject: () => "The mobile number on your Moz Rewards account has changed",
  preview: () => "If you changed it yourself, there's nothing to do.",
  heading: () => "Your mobile number has changed",
  reason: "This is a security notice about your Moz Rewards account.",
  Content: (p) => (
    <>
      <Para>
        The mobile number on your Moz Rewards account was changed on {formatDate(p.changedOn)} at{" "}
        {formatTime(p.changedOn)}. If you changed it yourself, there&apos;s nothing to do.
      </Para>
      <Para small>
        If this wasn&apos;t you, reply to this email straight away so we can lock the account.
      </Para>
    </>
  ),
});

export const accountEmailChanged = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: ["newEmailMasked"],
  props: z
    .object({
      to: z.enum(["old", "new"]),
      // Masked only (`maskEmail`): one character, ***, then the domain; a full address is refused.
      newEmailMasked: z.string().regex(/^[^\s@]\*\*\*@[^\s@]{1,253}$/),
    })
    .strict(),
  subject: (p) =>
    p.to === "old"
      ? "Your Moz Rewards account has moved to a new email address"
      : "Your Moz Rewards account now uses this email address",
  preview: (p) =>
    p.to === "old"
      ? `It now signs in with ${p.newEmailMasked}.`
      : "Sign in with a link sent to this address.",
  heading: () => "Your account's email address has changed",
  reason: "This is a security notice about your Moz Rewards account.",
  Content: (p) =>
    p.to === "old" ? (
      <>
        <Para>
          As our support team arranged, your Moz Rewards account now signs in with{" "}
          {p.newEmailMasked}. This address no longer signs in to it.
        </Para>
        <Para small>
          If this wasn&apos;t you, reply to this email straight away so we can lock the account.
        </Para>
      </>
    ) : (
      <>
        <Para>
          Your Moz Rewards account now signs in with this email address. Choose &quot;Sign in with
          email&quot; and use the link we send you; after that first sign-in, Google sign-in with
          this address works too.
        </Para>
        <Para small>Your points, rewards and memberships are all still there.</Para>
      </>
    ),
});

/**
 * P5-07 (plan row 6, design check HIGH-3): a passkey was added to or removed from the account. If it wasn't them,
 * they know at once. No link, no device details.
 */
const PASSKEY_CHANGE = {
  added: {
    subject: "A passkey was added to your Moz Rewards account",
    preview: "You can now sign in with this passkey.",
    line: "A new passkey was added to your Moz Rewards account. You can now use it to sign in and to confirm sensitive changes.",
  },
  removed: {
    subject: "A passkey was removed from your Moz Rewards account",
    preview: "That passkey can no longer be used to sign in.",
    line: "A passkey was removed from your Moz Rewards account. It can no longer be used to sign in or to confirm changes.",
  },
} as const;

export const passkeyChanged = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: [],
  props: z.object({ change: z.enum(["added", "removed"]) }).strict(),
  subject: (p) => PASSKEY_CHANGE[p.change].subject,
  preview: (p) => PASSKEY_CHANGE[p.change].preview,
  heading: (p) => PASSKEY_CHANGE[p.change].subject,
  reason: "This is a security notice about your Moz Rewards account.",
  Content: (p) => (
    <>
      <Para>{PASSKEY_CHANGE[p.change].line}</Para>
      <Para small>
        If this wasn&apos;t you, sign in, check Security settings and reply to this email.
      </Para>
    </>
  ),
});
