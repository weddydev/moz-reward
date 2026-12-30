import { FEATURED_LABEL } from "@/lib/offers/feed";
import { SHOP_TERMS_BY_COUNTRY } from "./countries";
import { OPERATOR } from "./operator";
import type { LegalPage } from "./types";

/**
 * Shop Terms (COMPLIANCE §2.1, §6, §8; P5-05), served at `/terms/shop` and agreed on `/join`: the applicant's
 * application stores this page's `version` (C-132). A draft for the solicitor (H-15, H-74). Controller roles and the
 * data-sharing terms follow `docs/compliance/CONTROLLER_ROLES.md` §4; plans and states follow PRODUCT §15.
 */
export const SHOP_TERMS: LegalPage = {
  slug: "shop-terms",
  title: "Shop Terms",
  summary:
    "The agreement between Moz Rewards and each shop: plans, running a loyalty programme, offers, reviews, and how each side looks after member data.",
  updated: "29 Dec 2026",
  version: "2026-12-29",
  draft: true,
  sections: [
    {
      heading: "Who these terms are between",
      blocks: [
        {
          kind: "p",
          text: `These terms are between ${OPERATOR.legalName} (${OPERATOR.address}; company number ${OPERATOR.companyNumber}), which runs Moz Rewards, and the business that applies on the join page ("the shop"). They apply from when the shop's account is activated. The person who applies confirms they may agree to them for the business.`,
        },
      ],
    },
    {
      heading: "Applying and plans",
      blocks: [
        {
          kind: "list",
          items: [
            "We review every application and may decline one. We activate the shop's account once the first payment is recorded.",
            "Plans are Monthly or Lifetime, at the price agreed when the shop applies. Payment is made outside the app; we record it and issue an invoice.",
            "We remind the owner 14, 7 and 1 days before a plan ends. After it ends there are 7 days of grace; then the dashboard becomes read-only (no new offers or announcements), while members keep their gold and can still redeem rewards and the shop can still approve requests.",
            "We may suspend a shop that breaks these terms or the law. A suspended shop's page shows a notice, and its members can't join, request points or redeem until it is restored.",
            "A shop may close at any time. Its members are told, and unlocked rewards stay redeemable for 30 days after closure.",
          ],
        },
      ],
    },
    {
      heading: "Running the loyalty programme",
      blocks: [
        {
          kind: "list",
          items: [
            "The shop sets its own programme (how gold is earned, ingot size, rewards, milestones, streaks, tiers, expiry) and must give the rewards it promises.",
            "Changes to rewards or milestones reach members with 14 days' notice before they apply, and never reduce gold a member already has.",
            "Approve points only for real purchases. Staff use their own accounts with a second factor; no shared logins. Staff can't award points to themselves, awards above a staff member's limit go to the owner, and no single award may exceed the platform's cap.",
            "Remove a leaver's access the same day.",
          ],
        },
      ],
    },
    {
      heading: "Offers and announcements",
      blocks: [
        {
          kind: "list",
          items: [
            "The shop is responsible for the accuracy of its offers: price, availability, terms and end time.",
            `Paid placements are always labelled "${FEATURED_LABEL}". Age-restricted offers (for example alcohol) must be marked so they are shown only to adults.`,
            "Marketing goes only through Moz Rewards' tools, only to members who agreed to the shop's marketing, and within the platform's limits: 2 announcements per 7 days, and no marketing push between 9pm and 8am.",
            "We may remove an offer or announcement that is misleading or breaks the law or our rules.",
          ],
        },
      ],
    },
    {
      heading: "Reviews",
      blocks: [
        {
          kind: "list",
          items: [
            "No reward or penalty may be linked to a rating or a review, and no one may be pressured to change one.",
            "Private feedback can't be deleted or hidden by the shop. A low rating may be answered to put things right, never on condition that a review changes.",
          ],
        },
        {
          kind: "see",
          text: "Review and Fake Review Policy",
          slug: "review-policy",
        },
      ],
    },
    {
      heading: "Member data: who is responsible",
      blocks: [
        {
          kind: "p",
          text: "The shop and Moz Rewards are each an independent controller. The shop is responsible for its member data: memberships, visits and points at the shop, notes its team keeps, and the marketing it sends. Moz Rewards is responsible for customer accounts, sign-in, security, fraud prevention, the Offers feed, the Market, the game and sending notifications.",
        },
        {
          kind: "p",
          text: "The shop sees, for its own members only: name, member ID, phone number (hidden until revealed; each reveal is logged), visits and purchases at the shop, progress, birthday day and month if given, marketing choice, and private feedback sent to it. It never sees a member's activity at other shops, email address, birth year, 18+ confirmation or device signals.",
        },
      ],
    },
    {
      heading: "Data-sharing terms",
      blocks: [
        {
          kind: "list",
          items: [
            "Purpose: use member data only to run the shop's own loyalty programme, offers and customer service on Moz Rewards.",
            "No onward use: no export for other purposes, no sale, no upload to advertising platforms, no combining with data bought elsewhere.",
            "Customer list export: owner only, after a fresh second-factor check; every export is logged; once downloaded, the file is the shop's responsibility.",
            "Security: keep sign-in details safe and accounts personal.",
            "Staff: the shop tells its own staff how their account data is used.",
            "Rights requests: a request the shop receives is passed to Moz Rewards within 2 working days; we handle export and deletion and tell the shop what it must do.",
            "Breaches: each side tells the other without undue delay, and within 24 hours, of a breach affecting the other's data.",
            "Registration: A shop in the UK confirms it has paid the ICO data protection fee or is exempt. A shop outside the UK meets its own country's duties instead.",
            "When the relationship ends, members are told, rewards are honoured for 30 days, and the shop's access ends; member accounts stay with Moz Rewards.",
          ],
        },
        { kind: "see", text: "How customer data is used: Privacy Policy", slug: "privacy-policy" },
      ],
    },
    ...SHOP_TERMS_BY_COUNTRY,
    {
      heading: "General",
      blocks: [
        {
          kind: "list",
          items: [
            "We work to keep Moz Rewards available and secure but don't promise it will never be interrupted.",
            "We may change these terms; the owner is told in the dashboard before a change applies.",
            `Questions: ${OPERATOR.supportEmail}. These terms are governed by the law of England and Wales.`,
          ],
        },
      ],
    },
  ],
};
