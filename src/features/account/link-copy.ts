import type { RecoveryLinkResult } from "@/server/services/account-recovery-links";
import type { LinkPageCopy } from "./link-pages";

/**
 * Customer copy for P2-13's emailed-link pages (UK English; PRODUCT §16, §17). Every answer a route can send back
 * has a card here (the `satisfies` checks keep the maps and the routes in step).
 */

const SUPPORT = "contact Moz Rewards support";

const busy = {
  limited: {
    title: "Too many attempts",
    body: "Please wait a minute, then open the link in your email again. It still works.",
  },
  unavailable: {
    title: "Briefly unavailable",
    body: "This is taking longer than it should. Please open the link in your email again in a minute.",
  },
} as const satisfies Record<string, LinkPageCopy>;

export const RECOVERY_CONFIRM_COPY = {
  intro: {
    title: "Confirm your new email address",
    body: "Press the button to confirm this address for your Moz Rewards account. Nothing changes unless you press it.",
  },
  submit: "Confirm my email address",
  pending: "Confirming…",
  missing: `This link doesn't work. Open the newest link in your email again, or ${SUPPORT} if you still need to move your account.`,
  results: {
    confirmed: {
      title: "Email address confirmed",
      body: "Thanks. Once a second member of our team approves the move, your account switches to this address after a 72-hour safety hold. We'll email you when it's done.",
    },
    invalid: {
      title: "This link doesn't work",
      body: `It may have been used already, or be more than 72 hours old. Please ${SUPPORT} if you still need to move your account.`,
    },
    ...busy,
  },
} as const satisfies {
  results: Record<Exclude<RecoveryLinkResult, "cancelled">, LinkPageCopy>;
} & Record<string, unknown>;

export const RECOVERY_CANCEL_COPY = {
  intro: {
    title: "Stop the email change",
    body: "If this email told you about a change to your Moz Rewards login email that you didn't ask for, press the button to stop it. Nothing happens unless you press it.",
  },
  submit: "Stop the change",
  pending: "Stopping…",
  missing: `This link doesn't work. Open the link in your email again, or ${SUPPORT} for help.`,
  results: {
    cancelled: {
      title: "Change stopped",
      body: `Your account keeps its current email address. If you didn't ask for the change, please ${SUPPORT} so we can check your account.`,
    },
    invalid: {
      title: "This link doesn't work",
      body: `It may have been used already, or the change has already finished or been stopped. Please ${SUPPORT} if you need help.`,
    },
    ...busy,
  },
} as const satisfies {
  results: Record<Exclude<RecoveryLinkResult, "confirmed">, LinkPageCopy>;
} & Record<string, unknown>;

/** The reasons `backTo(…, reason)` sends a refused download back with (`?data=`, services/dsar-download.ts). */
export type DsarRefusal = "expired" | "unavailable" | "limited" | "denied";

export const DSAR_DOWNLOAD_COPY = {
  intro: {
    title: "Download your data",
    body: "Press the button to download a copy of the data Moz Rewards holds about you, as a zip file.",
  },
  submit: "Download my data",
  pending: "Starting your download…",
  hint: "Your download should start in a moment. Look for a file named moz-rewards-my-data in your downloads.",
  missing:
    "This link doesn't work. Open the link in your email again, or sign in and download your data from Me.",
  results: {
    expired: {
      title: "This link has expired",
      body: "Download links work for 7 days and up to 5 downloads. You can ask for a new copy of your data from Me, under Privacy and data.",
      action: { label: "Ask for a new copy", href: "/me/privacy" },
    },
    denied: {
      title: "This download isn't available",
      body: `Please ${SUPPORT} if you need a copy of your data.`,
    },
    limited: {
      title: "Too many attempts",
      body: "Please wait a few minutes, then open the link in your email again.",
    },
    unavailable: busy.unavailable,
  },
} as const satisfies { results: Record<DsarRefusal, LinkPageCopy> } & Record<string, unknown>;

/** The same refusals, as one line on Me (the signed-in download sends them back to `/me?data=`). */
export const DSAR_ME_REFUSALS: Record<DsarRefusal, string> = {
  expired:
    "That download has expired: files are kept for 7 days and up to 5 downloads. You can ask for a new copy under Privacy and data.",
  denied: `That download isn't available. Please ${SUPPORT} if you need a copy of your data.`,
  limited: "Too many download attempts. Please wait a few minutes and try again.",
  unavailable: "Downloads are briefly unavailable. Please try again in a minute.",
};
