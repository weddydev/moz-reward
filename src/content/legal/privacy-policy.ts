import { FRAUD_LIMITS } from "@/lib/fraud/rules";
import { PRIVACY_BY_COUNTRY } from "./countries";
import { OPERATOR } from "./operator";
import type { LegalPage } from "./types";

const FAR_KM = FRAUD_LIMITS.farFromShopKm.toFixed(1);
const ACCURACY_KM = (FRAUD_LIMITS.farFromShopMaxAccuracyM / 1000).toLocaleString("en-GB");

/**
 * Privacy Policy (COMPLIANCE §2, §8; P5-05). A draft for the solicitor (H-15, H-74; the compliance drafts it is written
 * from are H-23): it follows `docs/compliance/ROPA.md`, `CONTROLLER_ROLES.md`, `COMPLAINTS_PROCESS.md` and the
 * retention schedule (COMPLIANCE §2.6). `docs/compliance/PRIVACY_COVERAGE.md` maps every ROPA row and data table to the
 * words used here, and its unit test fails when a new one isn't covered. The leaderboard paragraph is the ROPA's
 * drafted notice line word for word (C-309); the location section answers C-311 (ROPA 34a, DPIA §4, §8).
 */
export const PRIVACY_POLICY: LegalPage = {
  slug: "privacy-policy",
  title: "Privacy Policy",
  summary:
    "What personal information Moz Rewards and the shops you join use, why, who sees it, how long it is kept and your rights.",
  updated: "2 Jan 2027",
  version: "2027-01-02",
  draft: true,
  sections: [
    {
      heading: "Who is responsible",
      blocks: [
        {
          kind: "p",
          text: `Moz Rewards is run by ${OPERATOR.legalName}, ${OPERATOR.address}, company number ${OPERATOR.companyNumber}, registered with the Information Commissioner's Office as ${OPERATOR.icoNumber} ("we", "us"). We are the controller for your account, sign-in and security, fraud prevention, the Offers feed, the Market, the Stack the Gold game, sending notifications, and the work of our support and admin team.`,
        },
        {
          kind: "p",
          text: "Each shop you join is an independent controller for its member data: your membership of that shop, your visits and points there, any notes it keeps about you, and the marketing it sends you. Each shop is responsible for how it uses that information. We are responsible for your account and for keeping the service secure.",
        },
        {
          kind: "p",
          text: `Our contact for questions and complaints about your data is ${OPERATOR.privacyContactName}: ${OPERATOR.privacyEmail}. You can ask us for your data or to delete your account, and we will deal with the shops for you.`,
        },
      ],
    },
    {
      heading: "What a shop sees",
      blocks: [
        {
          kind: "p",
          text: "When you join a shop on Moz Rewards, that shop can see your name, phone number, member ID and your visits to that shop. If you give a birthday, it sees the day and month.",
        },
        {
          kind: "list",
          items: [
            "Your phone number is hidden until a member of the shop's team chooses to show it, and every time they do, it is recorded.",
            "The shop also sees your progress and rewards there, whether you have agreed to its marketing, any private feedback you send it, and notes its team writes about you.",
            "A shop never sees your activity at other shops, your email address, your birth year, whether you have confirmed you are 18 or over, or your device signals.",
            "A shop may use this only to run its own loyalty programme, offers and customer service on Moz Rewards. It may not sell it, upload it to advertising platforms or use it for anything else (our Shop Terms).",
          ],
        },
      ],
    },
    {
      heading: "What we collect and why",
      blocks: [
        {
          kind: "p",
          text: "We ask only for what each feature needs. We never ask for health, religion or other special category information; please don't type it into a note or a listing.",
        },
        {
          kind: "list",
          items: [
            "Account and sign-in: your email address and name, your Google account identifier if you sign in with Google, one-time sign-in links, and your signed-in sessions (browser name, a hashed IP address, when last seen). Why: to run your account (contract) and keep it secure (legitimate interests).",
            "Your profile: full name, mobile number (stored encrypted, with a keyed hash so it can be looked up), member ID, your sound and motion settings, and which version of our Terms of Use you agreed to and when. Why: contract.",
            'Your age: the "I am 13 or over" declaration when you join a UK shop with a UK mobile number. If you take the 18+ check, which everyone else needs to join, we ask for your birth month and year once, check them and do not store them: we keep only that you confirmed you are 18 or over and the date. If the answer shows you are under 18, we keep only the date of that answer, for 12 months; if you were joining your first shop, we keep nothing from it, and your sign-in (email address and sessions) stays until you delete your account. Why: to keep children safe (legitimate interests).',
            "Loyalty: the shops you join, your points requests (time, amount spent, items, and the reason if one is turned down), the gold added to or taken from your progress, digital receipts and any receipt photo, rewards and the one-time codes used to redeem them, tiers and streaks. Why: to run each shop's programme (contract; the shop decides, we run the system).",
            "Messages: your inbox, the push address and keys your browser gives us for notifications, and your notification settings. Why: service messages (contract); marketing from a shop only with your consent (see below).",
            "Private feedback: your star rating, the phrases you choose, your note and the shop's reply. Review help writes a suggested Google review draft on our own server from what you chose and wrote; nothing is sent to an outside AI service. Why: contract (features you choose).",
            "Offers: offers you claim and their codes, offers you save, and private offers you accept or skip. Why: contract; your consent for private offers and reminders.",
            "Birthday treats and win-back: your birthday (day and month, optional) and the draft offers a shop is shown before your birthday or after a long gap since your last visit. Why: your consent (the optional birthday and your marketing choice for that shop).",
            "Refer a friend: who referred whom at a shop, your invite code and the bonus paid; recent sign-in details are compared to stop someone referring themselves. Why: contract; fraud prevention (legitimate interests).",
            "Monthly recap: your visits, gold earned, ingots filled and favourite shop each month. Share cards never show your phone, email or member ID. Why: contract.",
            "The Market: your listings (photos with location data removed, title, description, price, town or postcode district, your contact number stored encrypted, whether you sell as a private person or a business, and a business seller's name and address), who revealed a seller's number and when, blocks, reports, moderation decisions, strikes and appeals. Why: contract; safety records (legitimate interests and the Online Safety Act).",
            '"Near me": if you tap it, your location (or, in the UK, the postcode you type) is used for that one search and never stored or logged. A postcode is looked up with postcodes.io (the postcode only).',
            "Support: when you contact us, a member of our team may look at the account details needed to help; every such look is recorded. Account recovery after lost access uses your member ID, the last shop you visited and your phone number, with a waiting period and a notice to your old email address.",
            "Rights requests and complaints: what you asked, the dates and the outcome, and any export file. Why: legal obligation.",
            "Security records: an audit log of who did what to which record and when (with a hashed IP address), application logs with tokens, phone numbers, emails and codes removed, error reports, and encrypted backups. Why: security and fault finding (legitimate interests; legal obligation where it applies).",
            "Error reports: when a page goes wrong, your browser sends us a report with the error message, the page address, your last taps, page changes and network requests, which box you typed in (never what you typed), and your browser, operating system and sometimes device model. We take out the labels of what you tapped, and emails, phone numbers and sign-in codes where we recognise them, but an error message can still hold other text. Nothing is stored on your device for this. Why: fault finding (legitimate interests).",
          ],
        },
        {
          kind: "p",
          text: "If you run or work at a shop, we also keep: the shop application (business and trading name, owner name, email, phone, address, optional Companies House number and plan choice; a bot check by Cloudflare Turnstile), plans, payment records and invoices (contract; accounting law), for a shop outside the UK its tax number for invoices, if it gives one (contract; accounting law), and staff accounts (email, password hash, second-factor secret and recovery codes, passkeys, role and award limit; contract and security). Shop owners who get the weekly summary email can turn it off in Settings or from the link in each email.",
        },
      ],
    },
    {
      heading: "Your location on a points request",
      blocks: [
        {
          kind: "p",
          text: `When you request points, you can tap "Add my location". This is optional: it is off on every request, we never ask for it in the background, and you can always request points without it. If you tap it, your browser sends your position once, with that one request.`,
        },
        {
          kind: "p",
          text: `We use it only to work out how far you are from the shop, to help prevent fraud. Your position itself is never stored or logged. We keep only the distance, and only when you were more than ${FAR_KM} km from the shop and your position was accurate to ${ACCURACY_KM} km or better: then the distance (rounded to 0.1 km) is kept with a fraud flag on that request for the shop's and our checks. Our reason is our legitimate interest in preventing fraud.`,
        },
      ],
    },
    {
      heading: "The Stack the Gold leaderboard",
      blocks: [
        {
          kind: "p",
          text: 'If you switch on Show me on leaderboards, other members of each shop you have joined can see your best Stack the Gold score that week, with your first name and the first letter of your last name if you have confirmed you are 18 or over, otherwise an anonymous name such as "Stacker 4821". We use your consent for this: it is off until you switch it on, and you can switch it off at any time on the leaderboard page, which takes you off every leaderboard at once. We keep each game for 12 months to check scores and stop cheating. The leaderboard has no prizes.',
        },
        { kind: "see", text: "How the game and its rewards work: Game Rules", slug: "game-rules" },
      ],
    },
    {
      heading: "Marketing messages",
      blocks: [
        {
          kind: "list",
          items: [
            "A shop can send you offers and news only if you agreed to that shop's marketing. The box is never ticked for you, and you can change your choice at any time in the app under Me, Notifications and offers.",
            "Marketing comes as push notifications and in your in-app inbox only, never by email.",
            "We keep a record of each choice you make: when, how and the exact wording you were shown.",
            "We limit marketing for every shop: no marketing push between 9pm and 8am, at most 2 announcements a week from each shop, and at most 5 marketing push notifications a week across all shops.",
            "Service messages (a points approval, a reward code, a sign-in link, a security notice) are not marketing and are sent whatever you choose, but muting a shop stops its push notifications.",
          ],
        },
      ],
    },
    {
      heading: "Fraud prevention and device signals",
      blocks: [
        {
          kind: "p",
          text: "To stop fake points requests and other abuse, when you sign in, request points or a shop approves points we note your browser family (for example Chrome or Safari) and a keyed hash of your IP address. Nothing is stored on or read from your device for this. These device signals are used only for fraud and security, never for marketing or analytics, and are kept for 90 days. Our checks may raise a fraud flag for our team or the shop to look at; a person decides what happens next. Our reason is our legitimate interest in preventing fraud.",
        },
      ],
    },
    {
      heading: "Analytics and cookies",
      blocks: [
        {
          kind: "p",
          text: "We use our own cookies and storage, and one security cookie set by Cloudflare, which protects our site from bots and attacks. If you choose Allow analytics, our own Umami analytics counts page views and events with your IP address anonymised and without advertising identifiers; it runs on our server and sends nothing to anyone else. If you choose No thanks, it never loads. There is no advertising and no tracking across other sites.",
        },
        { kind: "see", text: "The full list: Cookie Notice", slug: "cookie-notice" },
      ],
    },
    {
      heading: "Who we share it with",
      blocks: [
        {
          kind: "list",
          items: [
            "Each shop you join, as set out above.",
            "Other members, only where you choose: your leaderboard name and score, and a seller's number when a signed-in adult taps to reveal it on a Market listing.",
            "Service providers who work for us under contract: Hostinger (our servers, in the UK), Cloudflare (network protection, the Turnstile bot check and file storage), Backblaze (our encrypted backups, stored in the EU; we hold the only key), Resend and Brevo (sign-in and service emails), Sentry (error reports, with the personal details we recognise removed first), Google (if you sign in with Google) and your browser's push service (to deliver notifications).",
            "Map tiles on a shop owner's settings page and on the form to join as a shop come from OpenStreetMap, which sees the IP address of the browser that loads them, and postcodes are looked up with postcodes.io; neither receives your account details.",
          ],
        },
        {
          kind: "p",
          text: "We never sell your personal information and we do not use it for advertising.",
        },
      ],
    },
    {
      heading: "International transfers",
      blocks: [
        {
          kind: "p",
          text: "Your data is stored in the United Kingdom, and file storage and backups use Cloudflare with a European location. Some providers are based in the United States or route data through it. Where data leaves the UK we rely on UK adequacy regulations (including the UK–US data bridge for certified companies) or the UK's approved contract clauses.",
        },
      ],
    },
    {
      heading: "How long we keep it",
      blocks: [
        {
          kind: "list",
          items: [
            "Your account and profile: while you have an account. Accounts with no activity for 24 months are reviewed and may be deleted after a notice.",
            "Sign-in links: 24 hours. Sessions: until they end, plus 30 days.",
            "Points requests that were turned down or expired: 24 months. Private feedback: 24 months.",
            "Inbox notifications: up to 13 months. Receipt photos: 12 months. Game sessions: 12 months.",
            "Device signals: 90 days. Fraud flags: 24 months after they are closed.",
            "Market listings: 30 days after they end. Number reveal records: 12 months. Moderation records: 2 years after the last decision, including any appeal, or longer while an appeal is open or a suspension is in force.",
            "Offer claims and private offers: 24 months after the offer ends. Saved offers: 30 days after the offer ends.",
            "Data requests and account recoveries: 24 months after they finish; an export file is deleted after 7 days.",
            "Complaints about your data: 3 years after they are closed; if you delete your account, what you wrote is removed straight away.",
            "Audit logs: about 2 years (a locked copy: 25 months). Application logs: 180 days. Backups: 35 days.",
            "Shop invoices and payment records, with the tax number printed on them: 6 years (accounting law). The tax number saved for a shop outside the UK: until the shop removes it, or 30 days after the shop closes. A rejected shop application: 12 months.",
            "The record of gold added or taken away keeps only a membership number, no name or contact details, and stays after an account is deleted so each shop's books still add up.",
          ],
        },
      ],
    },
    {
      heading: "Your rights",
      blocks: [
        {
          kind: "list",
          items: [
            "See your data and get a copy (as JSON and CSV files), and take it elsewhere.",
            "Correct your details in the app, or ask us to.",
            "Delete your account. Deletion is finished within one month: your name, email, phone and birthday are removed, your Market listings go, feedback notes are removed, live reward and offer codes stop working, and you are signed out everywhere. Unredeemed rewards are lost. If you are the only owner of a shop, you must hand it over or close it first.",
            "Object to what we do on the basis of legitimate interests, ask us to restrict it, and withdraw any consent at any time (it doesn't affect what we did before).",
          ],
        },
        {
          kind: "p",
          text: `Ask in the app under Me, Privacy and data, or email ${OPERATOR.privacyEmail}. We answer within one month. If you ask a shop, it passes your request to us.`,
        },
      ],
    },
    {
      heading: "Children",
      blocks: [
        {
          kind: "p",
          text: "In the UK, Moz Rewards is for people aged 13 or over. If a shop you join is outside the UK, or your mobile number isn't a UK one, you must be 18 or over. The Market is UK only. Listing or contacting sellers on the Market, age-restricted offers and review help need you to confirm you are 18 or over. If you haven't, your name is never shown on a leaderboard. We never profile anyone for advertising.",
        },
      ],
    },
    {
      heading: "Complaints",
      blocks: [
        {
          kind: "p",
          text: `If you are unhappy with how we use your data, tell us: in the app under Me, Privacy and data, Make a complaint about my data; by email to ${OPERATOR.privacyContactName} at ${OPERATOR.privacyEmail} (no account needed); or ask a shop to pass it to us. We acknowledge your complaint within 30 days, look into it, and tell you the outcome without undue delay. We keep a record of each complaint for 3 years after it is closed. If you delete your account, what you wrote is removed straight away; the record that a complaint was made, what it was about and its dates stays, no longer linked to your name.`,
        },
        {
          kind: "p",
          text: "If you are still not satisfied, you can complain to the Information Commissioner's Office (ICO): ico.org.uk, or 0303 123 1113.",
        },
      ],
    },
    ...PRIVACY_BY_COUNTRY,
    {
      heading: "Changes to this policy",
      blocks: [
        {
          kind: "p",
          text: "When we change this policy we update the date at the top. Before we use your data for a new purpose, we tell you in the app or by email.",
        },
      ],
    },
  ],
};
