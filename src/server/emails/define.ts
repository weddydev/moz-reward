import "server-only";
import { z } from "zod";
import type { EmailBudgetKind } from "./budget";

/**
 * One email template (P2-11). Every email the app sends is defined with this and listed in registry.ts; nothing
 * else may build email HTML (eslint: `@react-email/*` only under src/server/emails, the provider only from
 * send.ts). Props are a strict schema: a template sees ids, names and dates it needs, never an address or phone
 * number (props.test.ts), and `personal` names the fields that are personal data, for review.
 */
export type EmailContext = { appUrl: string };

export type EmailTemplateDef<S extends z.ZodObject = z.ZodObject> = {
  /** Every template is transactional at launch; marketing would need one-click unsubscribe (COMPLIANCE §3). */
  kind: "transactional";
  budget: EmailBudgetKind;
  personal: readonly (keyof z.output<S> & string)[];
  props: S;
  subject: (p: z.output<S>) => string;
  preview: (p: z.output<S>) => string;
  heading: (p: z.output<S>) => string;
  /**
   * Its link carries a one-time token: it stays with Resend until Resend's share of the day is used (budget.ts). Every
   * template with a link among its props says true or false (emails.test.tsx).
   */
  secretLink?: boolean;
  /** Its link must never pass through a provider's click tracking, even if the mail then can't go (H-116, T-35). */
  noTrackedLinks?: true;
  /** The footer's "why you got this" line. */
  reason: string;
  Content: (p: z.output<S> & EmailContext) => React.JSX.Element;
  /** The plain-text part; default: the HTML converted (render.ts). Only for text that must stay exact. */
  text?: (p: z.output<S> & EmailContext) => string;
  /**
   * RFC 8058 one-click unsubscribe: the URL a mailbox provider POSTs to (on APP_URL, checked by render.ts), sent as
   * `List-Unsubscribe` + `List-Unsubscribe-Post`. Only the weekly owner email has one (plan weekly-unsubscribe §3).
   */
  listUnsubscribe?: (p: z.output<S> & EmailContext) => string;
};

export function defineEmailTemplate<S extends z.ZodObject>(
  def: EmailTemplateDef<S>,
): EmailTemplateDef<S> {
  const keys = Object.keys(def.props.shape);
  for (const field of def.personal) {
    if (!keys.includes(field)) throw new Error(`personal field "${field}" is not a prop`);
  }
  return def;
}

/** An absolute link; render.ts refuses any link that isn't on the environment's APP_URL. */
export const link = z.url({ protocol: /^https?$/ });
/** Free text from a person (names, a rejection reason): bounded, and React escapes it in HTML. */
export const name = z.string().trim().min(1).max(120);

/** Email subjects stay ≤ 78 characters (RFC 5322's line length): a long name is cut at a word with an ellipsis. */
export const SUBJECT_MAX = 78;

export function fitSubject(build: (name: string) => string, full: string): string {
  if (build(full).length <= SUBJECT_MAX) return build(full);
  const room = SUBJECT_MAX - build("").length - 1; // 1 for the ellipsis
  const words = full.split(/\s+/);
  let kept = "";
  for (const word of words) {
    const next = kept ? `${kept} ${word}` : word;
    if (next.length > room) break;
    kept = next;
  }
  // A single word longer than the room is cut mid-word (rare: a 60-character word).
  if (!kept) kept = full.slice(0, Math.max(0, room));
  return build(`${kept.replace(/[\s,.;:–-]+$/u, "")}…`);
}
