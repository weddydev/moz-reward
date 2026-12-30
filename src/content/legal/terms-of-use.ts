import { FEATURED_LABEL } from "@/lib/offers/feed";
import { TERMS_BY_COUNTRY } from "./countries";
import { OPERATOR } from "./operator";
import type { LegalPage } from "./types";

/**
 * Terms of Use for customers (COMPLIANCE §8; P5-05), served at `/terms`. A draft for the solicitor (H-15, H-74). It
 * describes the product as built (PRODUCT §3–§13, §17): one account across shops, each shop's own programme, the
 * request-and-approve flow, codes, the Market without payments, the free game.
 */
export const TERMS_OF_USE: LegalPage = {
  slug: "terms-of-use",
  title: "Terms of Use",
  summary:
    "The rules for using Moz Rewards as a customer: your account, collecting gold at shops, rewards, offers, the Market and the game.",
  updated: "29 Dec 2026",
  version: "2026-12-29",
  draft: true,
  sections: [
    {
      heading: "About these terms",
      blocks: [
        {
          kind: "p",
          text: `Moz Rewards is run by ${OPERATOR.legalName} (${OPERATOR.address}; company number ${OPERATOR.companyNumber}). These terms apply when you use the Moz Rewards app or website as a customer. Shops on Moz Rewards agree to separate Shop Terms. By creating an account you accept these terms. We ask you to confirm it before you join your first shop, and again when you join another after these terms have changed.`,
        },
        { kind: "see", text: "How we use your data: Privacy Policy", slug: "privacy-policy" },
      ],
    },
    {
      heading: "Your account",
      blocks: [
        {
          kind: "list",
          items: [
            "In the UK you must be 13 or over. If a shop you join is outside the UK, or your mobile number isn't a UK one, you must be 18 or over.",
            "Some features (the Market, age-restricted offers, review help) need you to confirm you are 18 or over.",
            "You sign in with Google or with a link we email you. Keep your email account secure: anyone who can open your email can sign in as you.",
            "One account per person. Your account works at every shop on Moz Rewards; your member ID and member QR code identify you at the counter.",
            "Give your real name and your own mobile number. Shops use them to recognise you.",
            "You can delete your account at any time (see the Privacy Policy). Unredeemed rewards are lost when you do.",
          ],
        },
      ],
    },
    {
      heading: "Collecting gold at a shop",
      blocks: [
        {
          kind: "list",
          items: [
            "Each shop runs its own loyalty programme and sets how much gold you earn, what each ingot unlocks and when progress expires. The shop is responsible for its programme and for giving the rewards it promises.",
            "After you buy something, request points in the app, or show your member QR code at the counter. The shop's team checks your purchase and approves or turns down the request. A request that isn't approved within 24 hours expires.",
            "You can have one open request at a shop at a time, and make up to 5 requests at a shop each day.",
            "Request points only for purchases you made yourself, at that shop, at that time.",
            "A shop can reverse gold it added by mistake or for a refund; you are told when it does. A reward you have already unlocked is not taken away.",
            "If a shop changes its rewards, members are told 14 days before the change applies. A change never reduces the gold you already have.",
            "Gold has no cash value, can't be bought, sold or moved to another person or shop, and is not a payment method.",
          ],
        },
      ],
    },
    {
      heading: "Rewards and codes",
      blocks: [
        {
          kind: "list",
          items: [
            "When you unlock a reward, tap Redeem at the shop to get a one-time code. It works for 15 minutes and only once; the shop's team confirms it.",
            "Rewards are valid for 90 days from when you unlock them, unless the shop gives longer.",
            "If a shop closes, you can still redeem unlocked rewards there for 30 days. While a shop is suspended, its rewards are paused.",
          ],
        },
      ],
    },
    {
      heading: "Offers",
      blocks: [
        {
          kind: "p",
          text: `Shops publish offers in the Offers feed and may send private offers to their members. The shop is responsible for each offer and its terms. Paid placements are labelled "${FEATURED_LABEL}". Age-restricted offers are shown only to customers who have confirmed they are 18 or over. We may remove an offer that is misleading or breaks our rules.`,
        },
      ],
    },
    {
      heading: "Feedback and reviews",
      blocks: [
        {
          kind: "p",
          text: "After a visit you can rate it and choose to post a review on Google or send feedback to the shop privately. Whatever you choose is up to you, and nothing you earn depends on it.",
        },
        {
          kind: "see",
          text: "Our rules on reviews: Review and Fake Review Policy",
          slug: "review-policy",
        },
      ],
    },
    {
      heading: "The Market",
      blocks: [
        {
          kind: "p",
          text: "The Market is UK only. It lets adults list items and contact sellers by phone. We don't take part in any sale: there are no payments in the app, and any deal is between buyer and seller. Listings must follow the Marketplace Rules.",
        },
        { kind: "see", text: "Marketplace Rules", slug: "marketplace-rules" },
      ],
    },
    {
      heading: "Stack the Gold",
      blocks: [
        {
          kind: "p",
          text: "The game is free to play. Some shops give a small gold bonus for reaching a score; no purchase is ever needed.",
        },
        { kind: "see", text: "Game Rules", slug: "game-rules" },
      ],
    },
    {
      heading: "Fair use",
      blocks: [
        {
          kind: "p",
          text: "Don't misuse Moz Rewards: no false requests, no cheating at the game, no harassment, and no attempt to get around our limits or security. We may limit, suspend or close an account that breaks these terms, and we may reverse gold or cancel rewards gained by fraud. You can ask us to review such a decision.",
        },
        { kind: "see", text: "Acceptable Use Policy", slug: "acceptable-use" },
      ],
    },
    {
      heading: "The service",
      blocks: [
        {
          kind: "list",
          items: [
            "Moz Rewards is free for customers. We work to keep it available and secure, but it may sometimes be unavailable, for example during maintenance.",
            "We may change or stop a feature. If a change affects you significantly we tell you in the app first.",
            "Nothing in these terms limits your rights as a consumer under UK law, or our liability where the law does not allow it to be limited.",
          ],
        },
      ],
    },
    ...TERMS_BY_COUNTRY,
    {
      heading: "Contact and law",
      blocks: [
        {
          kind: "p",
          text: `Questions or complaints: ${OPERATOR.supportEmail}. These terms are governed by the law of England and Wales; if you live elsewhere in the UK, you can also bring a claim in your local courts.`,
        },
      ],
    },
  ],
};
