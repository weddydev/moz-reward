import "server-only";
import { z } from "zod";
import { formatDate } from "@/lib/format-date";
import { CURRENCIES, formatBillAmount } from "@/lib/money";
import { defineEmailTemplate, fitSubject, link, name } from "../define";
import { Cta, Facts, Para, Rule } from "../layout";

/**
 * Staff invites and shop-account mail (`deferrable`: queued to the next UK day near the cap, never dropped) and
 * plan reminders (`reminder`: dropped near the cap; the dashboard banner still shows).
 */

/** How long a staff or owner invite link works (P2-04: `staff_invites.expires_at`). */
export const INVITE_EXPIRY = "7 days";

const PLAN_LABEL = { monthly: "Monthly", lifetime: "Lifetime" } as const;
const plan = z.enum(["monthly", "lifetime"]);

/** Staff invite (P2-04; restyled here, C-121). The link carries the single-use invite token: never log it. */
export const staffInvite = defineEmailTemplate({
  kind: "transactional",
  budget: "staff_invite",
  secretLink: true,
  personal: ["shopName", "inviterName"],
  props: z
    .object({ url: link, shopName: name, role: z.enum(["owner", "staff"]), inviterName: name })
    .strict(),
  subject: (p) => fitSubject((n) => `You're invited to join ${n} on Moz Rewards`, p.shopName),
  preview: (p) =>
    `${p.inviterName} invited you to ${p.shopName}. The link works once and expires in ${INVITE_EXPIRY}.`,
  heading: (p) => `Join ${p.shopName}`,
  reason: "Someone at a shop on Moz Rewards invited this address to their team.",
  Content: (p) => (
    <>
      <Para>
        {p.inviterName} invited you to join {p.shopName} as{" "}
        {p.role === "owner" ? "an owner" : "a member of the team"}. You&apos;ll set a password and
        turn on two-step verification with an authenticator app.
      </Para>
      <Cta
        href={p.url}
        label="Accept the invite"
        note={`Or copy this link into your browser. It works once and expires in ${INVITE_EXPIRY}:`}
      />
      <Rule />
      <Para small>
        Not expecting this? You can ignore this email. Nobody joins without the link.
      </Para>
    </>
  ),
});

/** PRODUCT §15: the application from `/join` arrived (P2-08). */
export const applicationReceived = defineEmailTemplate({
  kind: "transactional",
  budget: "application_received",
  personal: ["firstName", "businessName"],
  props: z.object({ firstName: name, businessName: name, plan }).strict(),
  // SR-M2: an anonymous visitor triggers this mail, so the subject carries none of their text.
  subject: () => "We've received your Moz Rewards application",
  preview: () => "We'll check it and email you as soon as we've decided.",
  heading: () => "Thanks, we've got your application",
  reason: "You applied to join Moz Rewards.",
  Content: (p) => (
    <>
      <Para>Hi {p.firstName},</Para>
      <Para>
        Thanks for applying to bring {p.businessName} to Moz Rewards on the {PLAN_LABEL[p.plan]}{" "}
        plan. We&apos;ll check your details and email you as soon as we&apos;ve decided.
      </Para>
      <Para small>
        You don&apos;t need to do anything else for now. If something in your application was wrong,
        just reply to this email.
      </Para>
    </>
  ),
});

/** PRODUCT §15 / P2-09: the application was turned down, with the admin's reason. */
export const applicationRejected = defineEmailTemplate({
  kind: "transactional",
  budget: "shop_account",
  personal: ["firstName", "businessName"],
  props: z
    .object({ firstName: name, businessName: name, reason: z.string().trim().min(1).max(500) })
    .strict(),
  subject: () => "About your Moz Rewards application",
  preview: () => "We can't activate your shop at the moment.",
  heading: () => "About your application",
  reason: "You applied to join Moz Rewards.",
  Content: (p) => (
    <>
      <Para>Hi {p.firstName},</Para>
      <Para>
        Thanks for applying to bring {p.businessName} to Moz Rewards. We&apos;re sorry, but we
        can&apos;t activate your shop at the moment.
      </Para>
      <Para>{p.reason}</Para>
      <Para small>If you think we&apos;ve got something wrong, reply to this email.</Para>
    </>
  ),
});

/**
 * PRODUCT §15: activation (P2-09). Approval and activation are one step (the admin records the payment and
 * activates), so this is the "approved" mail too: it carries the owner's invite link.
 */
export const shopActivated = defineEmailTemplate({
  kind: "transactional",
  budget: "shop_account",
  secretLink: true,
  personal: ["firstName", "shopName"],
  props: z
    .object({
      firstName: name,
      shopName: name,
      url: link,
      plan,
      /** null for a lifetime plan. */
      expiresOn: z.coerce.date().nullable(),
      shopCode: z.string().regex(/^[A-Z0-9-]{3,16}$/),
    })
    .strict(),
  subject: (p) => fitSubject((n) => `${n} is approved: welcome to Moz Rewards`, p.shopName),
  preview: () => "Set up your owner account to start rewarding your regulars.",
  heading: (p) => `Welcome, ${p.shopName}`,
  reason: "You applied to join Moz Rewards and your shop is now active.",
  Content: (p) => (
    <>
      <Para>Hi {p.firstName},</Para>
      <Para>
        Good news: {p.shopName} is approved and active on Moz Rewards. Set up your owner account to
        add your rewards, print your QR code and invite your team.
      </Para>
      <Facts
        rows={[
          ["Plan", PLAN_LABEL[p.plan]],
          ["Renews", p.expiresOn ? formatDate(p.expiresOn) : "Never (lifetime)"],
          ["Shop code", p.shopCode],
        ]}
      />
      <Cta
        href={p.url}
        label="Set up your account"
        note={`Or copy this link into your browser. It works once and expires in ${INVITE_EXPIRY}:`}
      />
      <Rule />
      <Para small>
        You&apos;ll set a password and turn on two-step verification with an authenticator app.
      </Para>
    </>
  ),
});

/**
 * P2-09: an invoice for a recorded payment; the link is the shop owner's download route (sign-in first), so the
 * mail says so (M4: the owner account may not be set up yet).
 */
export const invoiceIssued = defineEmailTemplate({
  kind: "transactional",
  budget: "shop_account",
  secretLink: false,
  personal: ["shopName"],
  props: z
    .object({
      shopName: name,
      invoiceNumber: z.string().regex(/^[A-Z0-9-]{1,24}$/),
      amountPence: z.number().int().min(0),
      /** IC-5: the invoice's own; "INR 25.00" outside the UK. */
      currency: z.enum(CURRENCIES),
      issuedOn: z.coerce.date(),
      url: link,
    })
    .strict(),
  subject: (p) => `Moz Rewards invoice ${p.invoiceNumber}`,
  preview: (p) =>
    `${formatBillAmount(p.amountPence, p.currency)}, issued ${formatDate(p.issuedOn)}.`,
  // The number is in the facts below (and the subject); the heading doesn't repeat it (P2-B close design review).
  heading: () => "Your invoice",
  reason: "This is a receipt for a payment your shop made to Moz Rewards.",
  Content: (p) => (
    <>
      <Para>Thanks for your payment. Here are the details for {p.shopName}:</Para>
      <Facts
        rows={[
          ["Invoice", p.invoiceNumber],
          ["Amount", formatBillAmount(p.amountPence, p.currency)],
          ["Issued", formatDate(p.issuedOn)],
        ]}
      />
      <Cta href={p.url} label="Download the invoice (PDF)" />
      <Para small>
        The link works once you&apos;re signed in to your shop&apos;s owner account. If you
        haven&apos;t set it up yet, use the link in your welcome email first.
      </Para>
    </>
  ),
});

/** PRODUCT §15 state matrix / P2-12: an admin suspended, restored or closed the shop. */
const STATUS_WORD = { suspended: "suspended", restored: "restored", closed: "closed" } as const;

export const shopStatusChanged = defineEmailTemplate({
  kind: "transactional",
  budget: "shop_account",
  personal: ["shopName"],
  props: z
    .object({
      shopName: name,
      status: z.enum(["suspended", "restored", "closed"]),
      effectiveOn: z.coerce.date(),
      /** Closed: customers can still redeem until this date (PRODUCT §15: 30 days). */
      redeemUntil: z.coerce.date().nullable(),
    })
    .strict(),
  subject: (p) =>
    fitSubject((n) => `${n} has been ${STATUS_WORD[p.status]} on Moz Rewards`, p.shopName),
  preview: (p) =>
    p.status === "suspended"
      ? "Customers can't collect or redeem gold until it's restored."
      : p.status === "restored"
        ? "Customers can collect and redeem gold again."
        : "Your customers have been told.",
  heading: (p) =>
    p.status === "suspended"
      ? "Your shop is suspended"
      : p.status === "restored"
        ? "Your shop is back on Moz Rewards"
        : "Your shop is closed",
  reason: "This is a notice about your shop's Moz Rewards account.",
  Content: (p) =>
    p.status === "suspended" ? (
      <>
        <Para>
          {p.shopName} was suspended on Moz Rewards on {formatDate(p.effectiveOn)}. While it&apos;s
          suspended, customers can&apos;t collect or redeem gold there, and your dashboard shows
          this notice only. Your customers keep their gold.
        </Para>
        <Para small>To talk to us about it, reply to this email.</Para>
      </>
    ) : p.status === "restored" ? (
      <>
        <Para>
          {p.shopName} was restored on Moz Rewards on {formatDate(p.effectiveOn)}. Your dashboard is
          open again, and customers can collect and redeem gold as before. Rewards that were still
          valid when the shop was suspended have had the suspended time added back.
        </Para>
        <Para small>If you have any questions, reply to this email.</Para>
      </>
    ) : (
      <>
        <Para>
          {p.shopName} closed on Moz Rewards on {formatDate(p.effectiveOn)}.
          {p.redeemUntil
            ? ` Customers can still redeem their rewards until ${formatDate(p.redeemUntil)}, and you can confirm them in your dashboard until then.`
            : ""}
        </Para>
        <Para small>If this is a mistake, reply to this email.</Para>
      </>
    ),
});

/** PRODUCT §15 / P2-10: the plan ends in 14, 7 or 1 days (each sent once; the copy names the date). */
export const planReminder = defineEmailTemplate({
  kind: "transactional",
  budget: "plan_reminder",
  personal: ["shopName"],
  props: z
    .object({
      shopName: name,
      expiresOn: z.coerce.date(),
      daysBefore: z.union([z.literal(14), z.literal(7), z.literal(1)]),
    })
    .strict(),
  // The date, never "tomorrow" or a day count: a job that catches up late (on the expiry day itself) stays true.
  subject: (p) =>
    fitSubject((n) => `${n}: your Moz Rewards plan ends on ${formatDate(p.expiresOn)}`, p.shopName),
  preview: (p) => `Renew before ${formatDate(p.expiresOn)} to keep everything running.`,
  heading: (p) => `Your plan ends on ${formatDate(p.expiresOn)}`,
  reason: "This is a reminder about your shop's Moz Rewards plan.",
  Content: (p) => (
    <>
      <Para>
        The Moz Rewards plan for {p.shopName} ends on {formatDate(p.expiresOn)}. To renew, reply to
        this email and we&apos;ll send you the payment details.
      </Para>
      <Para>
        If it isn&apos;t renewed, your dashboard goes into a 7-day grace period, then becomes
        read-only: you can still approve visits and confirm rewards, but not post offers or
        announcements. Your customers keep their gold.
      </Para>
      <Cta href={`${p.appUrl}/dashboard`} label="Open your dashboard" />
    </>
  ),
});

/** PRODUCT §16 data requests (P2-13): the customer's data export is ready to download (signed in). */
export const dataExportReady = defineEmailTemplate({
  kind: "transactional",
  budget: "data_request",
  secretLink: true,
  personal: [],
  props: z.object({ url: link, expiresAt: z.coerce.date() }).strict(),
  subject: () => "Your Moz Rewards data is ready to download",
  preview: (p) => `The download works until ${formatDate(p.expiresAt)}.`,
  heading: () => "Your data is ready",
  reason: "You asked for a copy of your Moz Rewards data.",
  Content: (p) => (
    <>
      <Para>
        The copy of your data you asked for is ready. Download it with the button below, or from Me
        in the app, before {formatDate(p.expiresAt)} (up to 5 times); after that it&apos;s deleted
        and you can ask again.
      </Para>
      <Cta href={p.url} label="Download your data" />
      <Para small>If you didn&apos;t ask for this, reply to this email straight away.</Para>
    </>
  ),
});

/** PRODUCT §16 data requests (P2-13): the account and its data were deleted. Sent to the old address once. */
export const deletionConfirmed = defineEmailTemplate({
  kind: "transactional",
  budget: "data_request",
  personal: [],
  props: z.object({ completedOn: z.coerce.date() }).strict(),
  subject: () => "Your Moz Rewards account has been deleted",
  preview: () => "This is the last email we'll send you.",
  heading: () => "Your account has been deleted",
  reason: "You asked us to delete your Moz Rewards account.",
  Content: (p) => (
    <>
      <Para>
        As you asked, we deleted your Moz Rewards account and your data on{" "}
        {formatDate(p.completedOn)}. Any gold and rewards you had are gone, and shops can no longer
        see you as a member.
      </Para>
      <Para small>
        This is the last email we&apos;ll send to this address. You&apos;re welcome back any time.
      </Para>
    </>
  ),
});
