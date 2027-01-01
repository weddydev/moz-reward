import "server-only";
import { z } from "zod";
import { defineEmailTemplate, fitSubject, link, name } from "../define";
import { Cta, Para, Rule } from "../layout";

/**
 * A shop owner's or staff member's two-step reset (P5-14, docs/plans/fu-A-mfareset.md rule 6): the person's link and the
 * notice to the shop's other owners. `security_notice` (critical: never dropped or delayed). The link carries a
 * single-use token: never log it.
 */
export const staffSecondFactorReset = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  secretLink: true,
  personal: ["shopName"],
  props: z.object({ url: link, shopName: name }).strict(),
  subject: () => "Set up two-step verification for Moz Rewards again",
  preview: () => "We reset your two-step verification. The link works for 24 hours.",
  heading: () => "Your two-step verification was reset",
  reason: "This is a security notice about your Moz Rewards account.",
  Content: (p) => (
    <>
      <Para>
        We reset the two-step verification on your account for {p.shopName}, and signed you out
        everywhere. Your old authenticator app, backup codes and passkeys no longer work.
      </Para>
      <Para>
        Open the link, sign in with your password, connect your authenticator app and save your new
        backup codes. Then sign in again with your password and a code.
      </Para>
      <Cta
        href={p.url}
        label="Set up two-step verification"
        note="Or copy this link into your browser. It works once and expires in 24 hours:"
      />
      <Rule />
      <Para small>
        Was your phone stolen? Change the password of this email account first. If you didn&apos;t
        ask for this, don&apos;t use the link and reply to this email straight away.
      </Para>
    </>
  ),
});

export const staffSecondFactorNotice = defineEmailTemplate({
  kind: "transactional",
  budget: "security_notice",
  personal: ["shopName", "firstName"],
  props: z.object({ shopName: name, firstName: name }).strict(),
  subject: (p) => fitSubject((n) => `Two-step verification was reset at ${n}`, p.shopName),
  preview: () => "Tell us straight away if you weren't expecting it.",
  heading: () => "A team member's two-step verification was reset",
  reason: "You're an owner of a shop on Moz Rewards.",
  Content: (p) => (
    <>
      <Para>
        Moz Rewards reset two-step verification for {p.firstName}, who is on the team at{" "}
        {p.shopName}, and signed them out everywhere. They have an email with a link to set it up
        again.
      </Para>
      <Para>If you weren&apos;t expecting this, reply to this email straight away.</Para>
    </>
  ),
});
