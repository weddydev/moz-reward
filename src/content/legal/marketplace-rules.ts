import {
  ACTIVE_LISTINGS_MAX,
  LISTING_DAYS,
  LISTING_PHOTOS_MAX,
  LISTINGS_PER_DAY,
} from "@/lib/marketplace/listing-fields";
import { STRIKES_TO_SUSPEND } from "@/lib/moderation/policy";
import type { LegalPage } from "./types";

const n = (value: number): string => value.toLocaleString("en-GB");

/** Marketplace Rules (COMPLIANCE §4, §8). A draft for the solicitor (H-74); facts quote the build's own limits. */
export const MARKETPLACE_RULES: LegalPage = {
  slug: "marketplace-rules",
  title: "Marketplace Rules",
  summary:
    "The rules for buying and selling on the Moz Rewards Market, and what happens when they are broken.",
  updated: "29 Dec 2026",
  version: "2026-12-29",
  draft: true,
  sections: [
    {
      heading: "What the Market is",
      blocks: [
        {
          kind: "p",
          text: "The Market lets people near you list items for sale and get in touch with each other. Moz Rewards shows the listings; we are not the seller, we don't take part in the sale and we never handle payment. Buyer and seller agree the deal between themselves, usually in person.",
        },
        {
          kind: "p",
          text: "There are no payments in the app. Never send money through a link someone gives you, and never pay before you have seen the item.",
        },
      ],
    },
    {
      heading: "Who can use the Market",
      blocks: [
        {
          kind: "list",
          items: [
            "The Market is open in the UK only. If every shop you have joined is outside the UK, you can't open it, sell or see a seller's number.",
            "You must be 18 or over to post a listing and to see a seller's phone number. We ask you to confirm this first.",
            "You need a Moz Rewards customer account. Shop staff and admin accounts can't sell.",
            "One person, one account. Don't sell for someone else or under someone else's name.",
          ],
        },
      ],
    },
    {
      heading: "Private and business sellers",
      blocks: [
        {
          kind: "p",
          text: "When you list, you say whether you are selling as a private person or as a business. If you sell goods you bought to resell, or you sell as part of a trade, you are a business seller: choose Business and give your business name and address. They are shown on every listing, so buyers know who they are dealing with and what rights they have.",
        },
        {
          kind: "p",
          text: "Buyers have more legal rights when they buy from a business. Business sellers must meet consumer law, including giving accurate descriptions and handling returns where the law requires it.",
        },
      ],
    },
    {
      heading: "Listing an item",
      blocks: [
        {
          kind: "list",
          items: [
            "List only things you own and are allowed to sell, and that are in the UK.",
            "Describe the item honestly, including any faults. Use your own photos of the actual item.",
            "Set a real price in pounds, or mark it Free. No placeholder prices.",
            "Give only your town or postcode district as the area, never your full address.",
            "Don't put phone numbers, email addresses or web links in the title or description: buyers contact you through the Market.",
            "Nothing from the Prohibited items list.",
            `You can have up to ${n(ACTIVE_LISTINGS_MAX)} active listings at once and post up to ${n(LISTINGS_PER_DAY)} listings a day, with up to ${n(LISTING_PHOTOS_MAX)} photos each. A listing ends after ${n(LISTING_DAYS)} days unless you renew it.`,
          ],
        },
        { kind: "see", text: "What you can't sell", slug: "prohibited-items" },
      ],
    },
    {
      heading: "Checks before and after a listing goes live",
      blocks: [
        {
          kind: "list",
          items: [
            "A new seller's first 3 listings are checked by a moderator before anyone else can see them.",
            "Every listing is checked automatically for prohibited items and for contact details in the text. A listing that is caught is held as Under review until a moderator looks at it.",
            "Photos have their location and camera details removed before anyone else sees them.",
            "A moderator may remove an illegal or prohibited listing at any time, with or without a report.",
          ],
        },
      ],
    },
    {
      heading: "Contacting a seller and meeting safely",
      blocks: [
        {
          kind: "list",
          items: [
            "Tap Reveal number to see the seller's number. We record that you revealed it, to protect both sides.",
            "Meet in a public place, like a café or a busy street, and bring someone with you if you can.",
            "Check the item before you pay. Never pay in advance, and never share bank or card details.",
            "Be polite. Harassment, threats and abuse are not allowed, on or off the app.",
          ],
        },
        {
          kind: "p",
          text: "You can block a seller from their profile. You then won't see their listings, and neither of you can reveal the other's number. You can unblock them from Me.",
        },
      ],
    },
    {
      heading: "When the rules are broken",
      blocks: [
        {
          kind: "p",
          text: "A moderator can approve a listing, remove it, warn the seller or suspend the seller from the Market. Every removal, warning and suspension comes with a reason in your inbox and a way to appeal.",
        },
        {
          kind: "p",
          text: `Each upheld removal, warning or suspension counts as a strike. ${n(STRIKES_TO_SUSPEND)} strikes suspend you from the Market automatically. While suspended you can't post, edit, renew or reveal numbers; the rest of Moz Rewards (your loyalty cards and rewards) is not affected. A strike that is overturned on appeal no longer counts.`,
        },
        {
          kind: "see",
          text: "How reports, complaints and appeals work",
          slug: "reporting-and-complaints",
        },
      ],
    },
    {
      heading: "Our responsibility",
      blocks: [
        {
          kind: "p",
          text: "We work to keep illegal and harmful listings off the Market, and we act on reports. We don't check every item or every seller, and we are not a party to any sale. [Solicitor to confirm: wording of the limitation of liability and the governing law.]",
        },
      ],
    },
  ],
};
