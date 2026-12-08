/**
 * The weekly owner email's one-click unsubscribe (plan `docs/plans/weekly-unsubscribe.md`): the page a person opens
 * from the email footer, and the RFC 8058 endpoint mailbox providers POST to. Both take the signed token as `token`
 * (never `t`: the Sentry scrubber redacts `token`-like names, src/lib/sentry-scrub.ts).
 */
export const WEEKLY_UNSUBSCRIBE_PAGE_PATH = "/email/weekly-unsubscribe";
export const WEEKLY_UNSUBSCRIBE_API_PATH = "/api/email/weekly-unsubscribe";

/** `<appUrl><path>?token=<token>` (the token is URL-safe by construction; encoded anyway). */
export const weeklyUnsubscribeUrl = (appUrl: string, path: string, token: string): string =>
  `${appUrl.replace(/\/+$/, "")}${path}?token=${encodeURIComponent(token)}`;

export const WEEKLY_UNSUBSCRIBE_COPY = {
  title: "Stop the weekly email",
  intro: (shop: string) =>
    `Stop the Monday summary email for ${shop}? It stops for every owner of the shop. You can turn it back on in Settings.`,
  submit: "Stop the weekly email",
  pending: "Stopping…",
  done: "Done. Turn it back on any time in Settings.",
  alreadyStopped: (shop: string) =>
    `The Monday summary email for ${shop} is already off. Turn it back on any time in Settings.`,
  invalid: "This link no longer works. Sign in and use Settings.",
  limited: "Too many attempts. Try again in a few minutes.",
  unavailable: "We can't do that right now. Try again in a few minutes.",
  noScript:
    "This button needs JavaScript. You can also sign in and turn the weekly email off in Settings.",
} as const;
