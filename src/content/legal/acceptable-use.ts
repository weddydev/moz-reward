import { OPERATOR } from "./operator";
import type { LegalPage } from "./types";

/**
 * Acceptable Use Policy (COMPLIANCE §8; P5-05). A draft for the solicitor (H-15, H-74). Applies to customers, shop
 * teams and Market users; names the abuse the product already guards against (fraud rules, award guards, game checks,
 * rate limits, moderation) rather than new rules.
 */
export const ACCEPTABLE_USE: LegalPage = {
  slug: "acceptable-use",
  title: "Acceptable Use Policy",
  summary: "What everyone using Moz Rewards (customers, shop teams and Market users) must not do.",
  updated: "13 Dec 2026",
  version: "2026-12-13",
  draft: true,
  sections: [
    {
      heading: "Be honest",
      blocks: [
        {
          kind: "list",
          items: [
            "Don't request points for purchases you didn't make, or ask staff to approve them.",
            "Shop teams: approve points only for real purchases, and never for yourself, family or friends without a purchase.",
            "Don't open extra accounts, refer yourself, or use someone else's account, member ID or codes.",
            "Don't cheat at Stack the Gold, for example with a changed app or automated taps.",
            "Don't publish misleading offers or fake reviews.",
          ],
        },
      ],
    },
    {
      heading: "Be respectful",
      blocks: [
        {
          kind: "list",
          items: [
            "Don't harass, threaten or abuse anyone, including shop staff and sellers.",
            "Don't post anything illegal, hateful, sexual or violent in names, notes, feedback, announcements, offers or listings.",
            "Don't use someone's phone number or details from Moz Rewards for anything other than the reason they shared it.",
            "Don't pretend to be someone else or a business you don't represent.",
          ],
        },
      ],
    },
    {
      heading: "Keep the service safe",
      blocks: [
        {
          kind: "list",
          items: [
            "Don't try to get around limits, checks or security, or access data or accounts that aren't yours.",
            "Don't copy data from the app in bulk, by scraping or by automated requests.",
            "Don't upload malware or anything that could harm the service or other people's devices.",
            "Shop teams: keep your own sign-in and second factor to yourself.",
          ],
        },
      ],
    },
    {
      heading: "The Market",
      blocks: [
        {
          kind: "p",
          text: "Listings must follow the Marketplace Rules and must not offer anything on the Prohibited Items list.",
        },
        { kind: "see", text: "Marketplace Rules", slug: "marketplace-rules" },
        { kind: "see", text: "Prohibited items", slug: "prohibited-items" },
      ],
    },
    {
      heading: "What we do",
      blocks: [
        {
          kind: "p",
          text: "Our systems flag unusual activity for a person on our team to check. We may remove content, reverse gold or cancel rewards gained unfairly, and limit, suspend or close an account or a shop. We tell you what we decided and why, and you can ask us to review it.",
        },
        {
          kind: "p",
          text: `Report a concern: use Report on a listing or a seller, or email ${OPERATOR.supportEmail}.`,
        },
      ],
    },
  ],
};
