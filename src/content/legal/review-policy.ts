import { OPERATOR } from "./operator";
import type { LegalPage } from "./types";

/**
 * Review and Fake Review Policy (COMPLIANCE §1, §8; DMCC Act 2024, CMA208; P5-05). A draft for the solicitor (H-15,
 * H-74). States the rules the product enforces: no review gating (the same steps and options for every rating), no
 * incentives, the review-incentive guard, review help on our own server, no published star ratings at launch.
 */
export const REVIEW_POLICY: LegalPage = {
  slug: "review-policy",
  title: "Review and Fake Review Policy",
  summary: "How feedback and reviews work on Moz Rewards, and what we do to keep reviews honest.",
  updated: "29 Dec 2026",
  version: "2026-12-29",
  draft: true,
  sections: [
    {
      heading: "The same choice for every rating",
      blocks: [
        {
          kind: "p",
          text: 'After a visit you can rate it from 1 to 5 stars. At every star rating the steps, the questions and the buttons are the same; only the name of your rating differs. First we ask what the shop could do better, and you choose "Send to the shop" or "Skip"; the two buttons are the same size.',
        },
        {
          kind: "p",
          text: 'If you send it, we tell you once the shop has it, and if the shop has a Google link you can still post on Google from the same screen. If you skip, you can still choose "Send to the shop privately", and if the shop has a Google link, "Post on Google" stands beside it, the same size and always in the same order. What you see next depends only on whether you send or skip, never on your stars. Nothing about a low rating adds steps, questions or delays, and you can always leave without choosing anything.',
        },
      ],
    },
    {
      heading: "No rewards for reviews",
      blocks: [
        {
          kind: "list",
          items: [
            "We never reward a review or a rating: no gold, offers, game plays or prize entries are linked to whether you review or what you say.",
            "Shops must never reward or punish feedback either. The feedback inbox has no way to send an offer, a star rating can never be used to choose who gets an offer, and any private offer sent to a customer within 14 days of their feedback is flagged for our moderators to check.",
            "A shop may contact you about a low rating to put things right, but never on condition that you change a review.",
            "Shops can't delete or hide private feedback.",
          ],
        },
      ],
    },
    {
      heading: "Review help",
      blocks: [
        {
          kind: "p",
          text: "If you choose review help, we put the phrases you picked and the note you wrote into a suggested draft, on our own server; no outside AI service is used. It never invents experiences you didn't describe, never picks a rating for you, works the same for every rating, and you edit the draft before you post it on Google yourself.",
        },
      ],
    },
    {
      heading: "Fake reviews",
      blocks: [
        {
          kind: "list",
          items: [
            "Only post a review about a visit you actually made, in your own words.",
            "Shops must not write reviews of their own business or of competitors, ask anyone to, or buy or swap reviews.",
            "We don't publish star ratings for shops in the app. If we ever do, we will show all ratings, including negative and recent ones, and take reasonable steps to stop fake ones.",
            "Reviews on Google are also subject to Google's own content policy.",
          ],
        },
      ],
    },
    {
      heading: "Report a concern",
      blocks: [
        {
          kind: "p",
          text: `If you think a shop is rewarding, pressuring or punishing reviews, or you have seen a fake review linked to Moz Rewards, tell us at ${OPERATOR.supportEmail}. We look into every report and may restrict or suspend a shop that breaks these rules.`,
        },
      ],
    },
  ],
};
