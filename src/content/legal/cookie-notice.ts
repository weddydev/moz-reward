import { CONSENT_COOKIE } from "@/lib/consent";
import { COUNTRY_COOKIE } from "@/lib/offers/country";
import type { LegalPage } from "./types";

/**
 * Cookie Notice (COMPLIANCE §2.8, §3, §8; P5-05). A draft for the solicitor (H-15, H-74). Written from the ROPA's
 * "Storage on the person's device" table: everything is ours except Cloudflare's bot-check cookie; analytics (self-hosted Umami) loads only after
 * "Allow analytics"; device signals are taken from the request, never stored on or read from the device (P4-08 H1).
 */
export const COOKIE_NOTICE: LegalPage = {
  slug: "cookie-notice",
  title: "Cookie Notice",
  summary:
    "The cookies and storage Moz Rewards uses on your device, why, and how to change your analytics choice.",
  updated: "1 Jan 2027",
  version: "2027-01-01",
  draft: true,
  sections: [
    {
      heading: "In short",
      blocks: [
        {
          kind: "p",
          text: "We use our own cookies and storage, and one security cookie set by Cloudflare, the service that protects our site: no advertising cookies and no tracking across other sites. Some are strictly necessary for the app to work. Analytics runs only if you allow it.",
        },
      ],
    },
    {
      heading: "Strictly necessary",
      blocks: [
        {
          kind: "p",
          text: "These are needed for what you ask the app to do, so they don't need your consent.",
        },
        {
          kind: "list",
          items: [
            "Session cookie: keeps you signed in.",
            "cf_clearance cookie: set by Cloudflare, the service that protects our site from bots and attacks. It shows that your browser passed Cloudflare's security check, so you aren't checked on every page. It can stay for up to a year.",
            `${CONSENT_COOKIE} cookie: remembers your analytics choice for 180 days.`,
            "Preference storage: remembers your sound and reduced-motion settings before you sign in. While you're signed in, it also holds a code that stands for your account, so your settings aren't mixed up with someone else's on a shared device. Signing out removes the code.",
            "Entry animation marker: stops a shop's welcome animation replaying during the same browser session.",
            "Offline member card and Wallet: keeps your member card, its latest QR code and a short copy of your Wallet on your device, so they show without signal. They are used for up to a day, then deleted the next time you open the app. Signing out removes them.",
            "Photo cache: keeps up to 60 of our own sample shop photos so they load faster. Signing out removes them.",
            "moz-push cookie: only if you turn on notifications. It remembers that for up to 30 days, so they keep working if your browser clears its storage while you're signed in.",
            "Install choice (moz:install): remembers that you installed the app, or the date you said no to installing it, so we don't keep offering. If you said no, we may offer again after 14 days.",
            "Android app marker (moz:android-app): only in our Android app, until you close it. It hides the Install button, as you already have the app.",
            `${COUNTRY_COOKIE} cookie: only if you choose a country on the Offers page. It remembers that country for 180 days. It holds a country code and nothing about you.`,
          ],
        },
      ],
    },
    {
      heading: "Notifications",
      blocks: [
        {
          kind: "p",
          text: "If you turn on notifications, your browser asks your permission first, after we explain what you'll get. Your browser then gives us a push address for your device. You can turn notifications off in the app or in your browser settings.",
        },
      ],
    },
    {
      heading: "Analytics (only with your OK)",
      blocks: [
        {
          kind: "p",
          text: "If you choose Allow analytics, we load Umami, an analytics tool that runs on our own server. It counts page views and events with your IP address anonymised, ignores the parts of web addresses that can carry sign-in links, respects Do Not Track, and uses no advertising identifiers. Nothing is shared with anyone else.",
        },
        {
          kind: "p",
          text: "If you choose No thanks, it never loads. You can change your mind at any time with the Cookie settings button at the end of this page; after you switch analytics off, it stops from the next page you open.",
        },
      ],
    },
    {
      heading: "Error reports",
      blocks: [
        {
          kind: "p",
          text: "When a page goes wrong, your browser sends us an error report: what failed, the page address, your last taps, page changes and network requests, which box you typed in (never what you typed), and your browser, operating system and sometimes device model. We and our error tool (Sentry) use it only to find and fix faults. Nothing is stored on your device for this.",
        },
      ],
    },
    {
      heading: "Device signals",
      blocks: [
        {
          kind: "p",
          text: "Device signals are used only to prevent fraud and keep accounts secure, never for marketing or analytics. When you sign in, request points or a shop approves points, our server notes your browser family and a keyed hash of your IP address from the request itself. Nothing is stored on or read from your device for this. They are kept for 90 days.",
        },
        {
          kind: "see",
          text: "More about how we use your data: Privacy Policy",
          slug: "privacy-policy",
        },
      ],
    },
  ],
};
