import { COUNTRIES, type CountryCode } from "@/lib/countries";
import { OPERATOR } from "./operator";
import type { LegalBlock, LegalSection } from "./types";

/**
 * What is different outside the UK (IC-4, docs/plans/countries.md): one section per shop country for the Privacy
 * Policy, the Terms of Use and the Shop Terms. Our own draft wording, marked "Draft — requires legal review" with the
 * page it is on. Only what the app does and what an official source says (sources: DECISIONS 29 Dec "IC-4 step A");
 * what an adviser still has to settle (the Saudi transfer ground, registration with SDAIA) is not claimed here.
 */
type CountryAbroad = Exclude<CountryCode, "GB">;
const ABROAD = ["SA", "IN", "PK"] as const satisfies readonly CountryAbroad[];

const CONTACT = `${OPERATOR.privacyContactName}, ${OPERATOR.privacyEmail}`;

/** The person's rights and where a complaint goes, which differ by law. */
const PRIVACY: Record<CountryAbroad, { rights: string; complaints: string }> = {
  SA: {
    rights: `You can ask why we use your data and on what legal basis, see it and get a copy, have it corrected or completed, and have it destroyed when it is no longer needed. You can withdraw any consent at any time. Ask in the app under Me, Privacy and data, or write to ${CONTACT}. We answer within 30 days.`,
    complaints: `Complaints: write to ${CONTACT}. You can also complain to the Saudi Data and AI Authority (SDAIA), within 90 days of the problem or of the day you learnt about it.`,
  },
  IN: {
    rights: `You can see a summary of your data and get a copy, ask who we shared it with, have it corrected, completed or deleted, and withdraw any consent at any time. From 13 May 2027 you can also name someone to use these rights for you if you die or can no longer use them yourself. Ask in the app under Me, Privacy and data, or write to ${CONTACT}. We answer within one month.`,
    complaints: `Complaints: write to ${CONTACT} first; we answer within one month. From 13 May 2027, if that doesn't settle it, you can complain to the Data Protection Board of India.`,
  },
  PK: {
    rights: `You have the rights listed under "Your rights". Ask in the app under Me, Privacy and data, or write to ${CONTACT}. We answer within one month.`,
    complaints: `Complaints: write to ${CONTACT}. We look into every complaint and tell you the outcome.`,
  },
};

/** The money a shop in each country pays its plan in, in words. */
const CURRENCY: Record<CountryAbroad, string> = {
  SA: "Saudi riyals",
  IN: "Indian rupees",
  PK: "Pakistani rupees",
};

/** What the shop takes care of itself, instead of the UK's ICO fee. */
const SHOP_DUTIES: Record<CountryAbroad, string> = {
  SA: "The shop follows the law of Saudi Arabia, including its rules on personal data, consumer protection, advertising and tax. Under the Personal Data Protection Law it tells the Saudi Data and AI Authority (SDAIA) itself, within 72 hours, about a breach of its own member data that may cause harm.",
  IN: "The shop follows the law of India, including its rules on personal data (the main duties of the Digital Personal Data Protection Act start on 13 May 2027), consumer protection, advertising and tax.",
  PK: "The shop follows the law of Pakistan, including any rules on personal data, consumer protection, advertising and tax.",
};

const sections = (
  heading: (country: string) => string,
  blocks: (code: CountryAbroad, country: string) => readonly LegalBlock[],
): readonly LegalSection[] =>
  ABROAD.map((code) => {
    const { name } = COUNTRIES[code];
    return { heading: heading(name), blocks: blocks(code, name) };
  });

export const PRIVACY_BY_COUNTRY = sections(
  (country) => `If you are in ${country}`,
  (code, country) => [
    {
      kind: "p",
      text: `This part applies if you join a shop in ${country} or live there. The rest of this policy applies too.`,
    },
    {
      kind: "list",
      items: [
        `Who runs the service: ${OPERATOR.legalName}, as in the UK. Each shop you join is responsible for its own member data.`,
        `What we keep and why: the same as for every customer, listed under "What we collect and why". You must be 18 or over, so we ask for your birth month and year once, check them and do not store them.`,
        `Where it is kept: outside ${country}. Your data is stored on our server in London, with files and backups in Europe. Some of the companies that send our emails and handle our error reports are based in the United States.`,
        PRIVACY[code].rights,
        PRIVACY[code].complaints,
      ],
    },
  ],
);

export const TERMS_BY_COUNTRY = sections(
  (country) => `If you join a shop in ${country}`,
  (_code, country) => [
    {
      kind: "list",
      items: [
        "You must be 18 or over. We ask for your birth month and year once, before you join, and do not store them.",
        "You earn gold when the shop's team approves a purchase you made there. The shop sets how much gold a purchase earns and what each full ingot unlocks.",
        "You redeem an unlocked reward at the shop with a one-time code, which works for 15 minutes. A reward is valid for 90 days from when you unlock it, unless the shop gives longer.",
        "Gold towards your next ingot can expire only if the shop has chosen that, and never sooner than 12 months after your last approved visit. We tell you 30 and 7 days before. A reward you have already unlocked keeps its own date.",
        "For daily limits, streaks and expiry, a new day starts at midnight UK time.",
        "The Market is open in the UK only.",
        `You keep every right the law of ${country} gives you as a consumer. Nothing in these terms takes one away.`,
      ],
    },
  ],
);

export const SHOP_TERMS_BY_COUNTRY = sections(
  (country) => `Shops in ${country}`,
  (code) => [
    {
      kind: "list",
      items: [
        "The person who applies is 18 or over and may act for the business.",
        `The fee is agreed, paid and invoiced in ${CURRENCY[code]}.`,
        "Our invoices show no UK VAT. The shop finds out which taxes it must report or pay in its own country on our fee, and does so itself.",
        "Members must be 18 or over; we check this when they join.",
        SHOP_DUTIES[code],
      ],
    },
  ],
);
