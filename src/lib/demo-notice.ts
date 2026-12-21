import { OPERATOR } from "@/content/legal/operator";

/**
 * The international demo's notice (phase DI, DI-04; DECISIONS 21 Dec "International demo"): the one place its words
 * live. The badge's dialog and `/demo-terms` both read it, and the storage key is derived from the text, so changing a
 * word here is a one-line edit that also shows the notice once more on every device. The text is the brief's draft
 * word for word, awaiting the human's approval (docs/plans/DI-04.md "Waiting for the human").
 */
export const DEMO_NOTICE = {
  title: "This is a demo version of Moz Rewards.",
  paragraphs: [
    "It is provided only so you can see how the service works. It is not the final service: features, content and data may change or be removed. The legal, privacy and regulatory requirements of your country will be met in the full release before it launches there. Please don't rely on it for real business.",
    "For shops outside the UK, the information entered is used only for this demo, is stored on servers in Europe, and is deleted after the demo; you can ask us to delete it sooner.",
  ],
} as const;

/** The badge's label. */
export const DEMO_BADGE_LABEL = "Demo version";

/** `/demo-terms`: the notice again, with who to contact and the date it was written. */
export const DEMO_TERMS_PATH = "/demo-terms";
export const DEMO_TERMS = {
  title: "Demo terms",
  /** The legal pages' one contact source (placeholder until the client gives it, H-15). */
  contact: OPERATOR.supportEmail,
  updated: "22 Dec 2026",
} as const;

/** FNV-1a (32-bit) of a string, as 8 hex digits: a stable short version of the text, not a security hash. */
export function textVersion(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The local storage key that remembers the notice was seen on this device, for this wording. */
export function demoNoticeKey(notice: { title: string; paragraphs: readonly string[] }): string {
  return `moz:demo-notice:${textVersion([notice.title, ...notice.paragraphs].join("\n"))}`;
}

export const DEMO_NOTICE_KEY = demoNoticeKey(DEMO_NOTICE);

/** Paths the badge and the notice never show on (the admin console: DI-04 "not admin"). */
export const isDemoNoticeHidden = (pathname: string): boolean =>
  pathname === "/admin" || pathname.startsWith("/admin/");

/** Minimal storage surface, so the first-visit rule is testable without a browser. */
export type NoticeStorage = Pick<Storage, "getItem" | "setItem">;

/**
 * Should the notice open by itself? Not when this device has seen this wording; when storage throws (blocked, private
 * browsing), at most once per page load (`shownThisLoad`), never on every navigation.
 */
export function shouldAutoOpen(
  storage: () => NoticeStorage,
  shownThisLoad: boolean,
  key: string = DEMO_NOTICE_KEY,
): boolean {
  if (shownThisLoad) return false;
  try {
    return storage().getItem(key) !== "1";
  } catch {
    return true;
  }
}

/** Remembers the notice was seen; a blocked storage is ignored (the per-load flag covers it). */
export function rememberSeen(storage: () => NoticeStorage, key: string = DEMO_NOTICE_KEY): void {
  try {
    storage().setItem(key, "1");
  } catch {
    // Storage blocked: shown again on the next page load, never on a navigation.
  }
}
