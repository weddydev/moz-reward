import {
  APPEAL_TEXT_MAX,
  APPEAL_WINDOW_DAYS,
  MODERATION_RETENTION_YEARS,
  REPORT_DETAILS_MAX,
  REPORT_REVIEW_HOURS,
  STRIKES_TO_SUSPEND,
} from "@/lib/moderation/policy";
import type { LegalPage } from "./types";

const n = (value: number): string => value.toLocaleString("en-GB");

/**
 * Reporting and Complaints (COMPLIANCE §4, §8; Online Safety Act complaints duties). A draft for the solicitor (H-74).
 * The review timeframe and appeal window are the moderation policy's constants (one source: the acknowledgement,
 * the SLA timer and this page all read `REPORT_REVIEW_HOURS`).
 */
export const REPORTING_AND_COMPLAINTS: LegalPage = {
  slug: "reporting-and-complaints",
  title: "Reporting and complaints",
  summary: `How to report a listing or a seller, what happens next (a review within ${n(REPORT_REVIEW_HOURS)} hours), and how to appeal or complain.`,
  updated: "1 Jan 2027",
  version: "2027-01-01",
  draft: true,
  sections: [
    {
      heading: "What you can report",
      blocks: [
        {
          kind: "list",
          items: [
            "A listing: a prohibited item, a scam, something misleading or offensive, or contact details in the text. Use Report on the listing.",
            "A seller: a scam, harassment or someone pretending to be someone else. Use Report on the seller's profile.",
            "An offer you were shown, from the offer page.",
          ],
        },
        {
          kind: "p",
          text: `Choose a reason and, if you like, add up to ${n(REPORT_DETAILS_MAX)} characters of detail. You need to be signed in. You can't report your own listing, and one open report per item is enough: reporting it again gives you the same answer.`,
        },
        {
          kind: "p",
          text: "If someone is in danger, or a crime is happening, call 999. For fraud, contact Action Fraud on 0300 123 2040.",
        },
      ],
    },
    {
      heading: "What happens after you report",
      blocks: [
        {
          kind: "list",
          items: [
            `You get an acknowledgement straight away, on screen and in your inbox. We review every report within ${n(REPORT_REVIEW_HOURS)} hours.`,
            "A moderator looks at the item and decides: no action, or remove the listing, warn the seller, or suspend the seller from the Market.",
            "We tell you the outcome in your inbox when it is decided.",
            "The person you report is never told who reported them.",
          ],
        },
        {
          kind: "p",
          text: "Illegal items are removed on sight, whether or not anyone has reported them.",
        },
      ],
    },
    {
      heading: "If a decision is about you",
      blocks: [
        {
          kind: "p",
          text: `If we remove your listing, warn you or suspend you, we tell you why in your inbox (and by notification if you've turned them on), with a link to appeal. Each upheld decision is a strike; ${n(STRIKES_TO_SUSPEND)} strikes suspend you from the Market.`,
        },
      ],
    },
    {
      heading: "How to appeal",
      blocks: [
        {
          kind: "list",
          items: [
            "Open the decision from your inbox, or from My listings, and choose See why and appeal.",
            `Tell us why you think the decision was wrong, in up to ${n(APPEAL_TEXT_MAX)} characters. You have ${n(APPEAL_WINDOW_DAYS)} days from the decision, even if the listing has expired.`,
            "A different moderator from the one who decided reviews your appeal, wherever we have one.",
            "We tell you the result in your inbox. If the appeal succeeds, the strike is removed and a listing that hasn't expired goes back on the Market.",
            "You can appeal each decision once.",
          ],
        },
      ],
    },
    {
      heading: "Complaints about us",
      blocks: [
        {
          kind: "p",
          text: "You can complain about how we handled a report or an appeal, about content you think we should have removed, or about how we run the Market and keep it safe. [Client to confirm: the complaints contact, for example an email address, and who handles it.]",
        },
        {
          kind: "p",
          text: "We acknowledge every complaint, look into it, and tell you what we found and what we did. [Solicitor to confirm: the complaint response time and any further route, such as Ofcom's information about online safety complaints.]",
        },
        {
          kind: "p",
          text: "Complaints about your personal data follow the process in our Privacy Policy, and you can also contact the Information Commissioner's Office.",
        },
      ],
    },
    {
      heading: "What we keep",
      blocks: [
        {
          kind: "p",
          text: `We keep reports, decisions and appeals for ${n(MODERATION_RETENTION_YEARS)} years after the last decision, including any appeal, as a record of how we keep the Market safe. If you delete your account, your reports are kept without your name. [Solicitor to confirm: this retention period (COMPLIANCE §2.6).]`,
        },
      ],
    },
    {
      heading: "More",
      blocks: [
        { kind: "see", text: "Marketplace Rules", slug: "marketplace-rules" },
        { kind: "see", text: "Prohibited items", slug: "prohibited-items" },
      ],
    },
  ],
};
