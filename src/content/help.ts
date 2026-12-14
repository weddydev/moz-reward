import { DSAR_FILE_DAYS } from "@/lib/dsar";
import { OPERATOR } from "./legal/operator";

/**
 * The help page's questions (P5-01; PRODUCT §17 "help page with FAQs"). UK English, plain answers that point to the
 * screen where the customer does the thing. The policy pages are listed under them (`/help`).
 */
export type HelpQuestion = { id: string; question: string; answer: string };

export const HELP_QUESTIONS: readonly HelpQuestion[] = [
  {
    id: "collect",
    question: "How do I collect gold?",
    answer:
      "Show the QR code on your member card (Me) at the till, or scan the shop's counter code from the Scan tab and ask for your gold. The shop confirms it, and the gold shows in your Wallet.",
  },
  {
    id: "rewards",
    question: "When can I use a reward, and does it expire?",
    answer:
      "A reward unlocks when you fill an ingot at that shop. Open the shop in your Wallet, tap the reward and show the code at the till. Each reward shows the date it expires.",
  },
  {
    id: "offers",
    question: "How do I stop a shop sending me offers?",
    answer:
      "Go to Me, then Notifications and offers, and switch that shop's offers off. You can switch them back on at any time. Offers come as notifications and in your inbox, never by email.",
  },
  {
    id: "phone",
    question: "How do I change my name, phone number or birthday?",
    answer:
      "Go to Me, then Edit profile. To change your phone number you may be asked to sign in again first, and we email you to say it changed.",
  },
  {
    id: "devices",
    question: "I signed in on a phone I no longer have. What do I do?",
    answer:
      "Go to Me, then Signed-in devices, and sign that device out, or choose Sign out everywhere else.",
  },
  {
    id: "export",
    question: "How do I get a copy of my data?",
    answer: `Go to Me, then Privacy and data, and choose Download my data. We email you a link when it is ready, and it also shows on Me. The link works for ${String(DSAR_FILE_DAYS)} days.`,
  },
  {
    id: "delete",
    question: "How do I delete my account?",
    answer:
      "Go to Me, then Privacy and data, then Delete my account, or open the delete account page from any browser and sign in. You are signed out everywhere at once, unredeemed rewards are lost, and the deletion is finished within one month. The record of gold added or taken away keeps only a membership number, so each shop's books still add up.",
  },
  {
    id: "email",
    question: "I can no longer use my email address. Can I get my account back?",
    answer: `Yes. Email ${OPERATOR.supportEmail} with your member ID. We check it with the last shop you visited and your phone number, wait 72 hours in case it wasn't you, and tell your old email address before the change.`,
  },
  {
    id: "contact",
    question: "How do I contact Moz Rewards?",
    answer: `Email ${OPERATOR.supportEmail}. For anything about your personal data, email ${OPERATOR.privacyEmail}.`,
  },
];
