import type { LegalPage, LegalSection } from "./types";

/**
 * The prohibited categories (COMPLIANCE §4), in the order and wording of the keyword filter's groups
 * (`PROHIBITED_TERM_GROUPS` in `src/lib/moderation/default-terms.ts`; a unit test keeps the two in step and checks
 * every COMPLIANCE §4 item is named here). Each entry: the category, then plain examples.
 */
export const PROHIBITED_CATEGORIES: readonly { category: string; examples: readonly string[] }[] = [
  {
    category:
      "Weapons and bladed items, crossbows, air guns, replica firearms, ammunition, fireworks",
    examples: [
      "Guns of any kind, including air guns, BB guns, deactivated and replica firearms, and their parts",
      "Knives, swords, machetes, knuckle dusters and other bladed or offensive weapons",
      "Crossbows, catapults sold as weapons, stun guns, tasers and pepper or CS spray",
      "Ammunition, pellets sold with a weapon, and fireworks of any category",
    ],
  },
  {
    category: "Tobacco, vapes, e-liquids, alcohol",
    examples: [
      "Cigarettes, cigars, rolling tobacco and nicotine pouches",
      "Vapes, e-cigarettes, e-liquids and refill pods",
      "Alcoholic drinks of any strength",
    ],
  },
  {
    category: "Medicines, prescription items, controlled drugs, paraphernalia, cure claims",
    examples: [
      "Prescription and over-the-counter medicines, and medical devices that need a prescription",
      "Controlled drugs and anything sold as a 'legal high'",
      "Drug paraphernalia, such as grinders or pipes sold for drug use",
      "Anything claiming to cure, treat or prevent an illness",
    ],
  },
  {
    category: "Live animals",
    examples: ["Pets, livestock, fish, birds and insects, including 'free to a good home'"],
  },
  {
    category: "Counterfeit or replica goods, pirated software and media",
    examples: [
      "Fake or replica branded goods, including clothes, bags, watches and perfume",
      "Copied or pirated films, music, games and software, and devices set up to stream without paying",
    ],
  },
  {
    category: "Stolen goods, ID documents, bank cards, accounts and logins",
    examples: [
      "Anything stolen or that you have reason to think is stolen",
      "Passports, driving licences, ID cards and other official documents",
      "Bank cards, account details, and accounts or logins for any service or game",
    ],
  },
  {
    category: "Adult products and services",
    examples: ["Sex toys, adult films and images, and any adult or escort services"],
  },
  {
    category: "Recalled or unsafe products, used child car seats and helmets",
    examples: [
      "Products that have been recalled or that don't meet UK safety rules",
      "Used child car seats and used safety helmets (their damage can't be seen)",
    ],
  },
  {
    category: "Event tickets, gift cards, vouchers",
    examples: ["Tickets for events or travel, gift cards, vouchers and loyalty points"],
  },
  {
    category: "Loans, investments, crypto, gambling, jobs with upfront fees",
    examples: [
      "Loans, credit, investments and cryptocurrency",
      "Gambling, lotteries, raffles and betting tips",
      "Jobs or 'opportunities' that ask for a fee up front",
    ],
  },
  {
    category: "Hazardous chemicals, gas canisters, ivory or protected wildlife",
    examples: [
      "Hazardous or corrosive chemicals, pesticides and gas canisters",
      "Ivory, and any part of a protected animal or plant",
    ],
  },
];

const categorySections: LegalSection[] = PROHIBITED_CATEGORIES.map(({ category, examples }) => ({
  heading: category,
  blocks: [{ kind: "list", items: examples }],
}));

/** Prohibited Items (COMPLIANCE §4, §8). A draft for the solicitor (H-74). */
export const PROHIBITED_ITEMS: LegalPage = {
  slug: "prohibited-items",
  title: "Prohibited items",
  summary:
    "What can't be listed on the Moz Rewards Market, and what happens to a listing that breaks this list.",
  updated: "12 Dec 2026",
  version: "2026-12-12",
  draft: true,
  sections: [
    {
      heading: "The short version",
      blocks: [
        {
          kind: "p",
          text: "Don't list anything illegal, dangerous, age-restricted, fake, stolen or financial. If you're not sure whether something is allowed, don't list it. This list can change, and it applies whether you are a private or a business seller.",
        },
      ],
    },
    ...categorySections,
    {
      heading: "How we enforce this list",
      blocks: [
        {
          kind: "list",
          items: [
            "Every new and edited listing is checked against a list of prohibited words, including disguised spellings. A match holds the listing as Under review until a moderator decides.",
            "Moderators remove listings that break this list, with or without a report, and illegal items on sight.",
            "A removal is a strike against the seller's account and comes with a reason and a way to appeal.",
            "Where an item may be a crime, we may keep the listing's details and share them with the police when the law requires it.",
          ],
        },
        {
          kind: "see",
          text: "Report a listing, or appeal a decision",
          slug: "reporting-and-complaints",
        },
      ],
    },
  ],
};
