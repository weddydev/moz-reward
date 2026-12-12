import { z } from "zod";
import {
  ACTION_REASON_MAX,
  ACTION_REASON_MIN,
  APPEAL_TEXT_MAX,
  DECISION_ACTIONS,
  REPORT_DETAILS_MAX,
  REPORT_REASON_VALUES,
  reasonRequired,
  reportReasonAllowed,
} from "./policy";

/**
 * P4-04 form and action inputs (plan §4.2, §5; D5, D10, D11). Client-safe: the report sheet, the appeal form and the
 * moderator's decision form validate with the same schemas the server actions parse. Lengths count characters as
 * the database does (code points); the details, appeal text and reasons are trimmed, and empty details are none.
 */

const uuid = z.uuid().transform((id) => id.toLowerCase());
const codePoints = (s: string): number => Array.from(s).length;

/** A seller's public profile code (P4-01 §9 MUST 7). */
export const SELLER_CODE = /^[0-9a-hjkmnp-tv-z]{12}$/;

/** Text of at most `max` characters, trimmed; a loose raw ceiling first so a 5,000-character paste is refused cheaply. */
const text = (max: number) =>
  z
    .string()
    .max(max * 4)
    .transform((s) => s.trim())
    .refine((s) => codePoints(s) <= max, { message: `At most ${String(max)} characters.` });

export const REPORT_DETAILS_MESSAGE = `Keep it to ${String(REPORT_DETAILS_MAX)} characters.`;

const details = z
  .string()
  .max(REPORT_DETAILS_MAX * 4, { message: REPORT_DETAILS_MESSAGE })
  .transform((s) => s.trim())
  .refine((s) => codePoints(s) <= REPORT_DETAILS_MAX, { message: REPORT_DETAILS_MESSAGE })
  .transform((s) => (s === "" ? null : s))
  .optional()
  .transform((s) => s ?? null);

const common = {
  reason: z.enum(REPORT_REASON_VALUES, { message: "Choose a reason." }),
  details,
  /** Turnstile on every report (SECURITY §6, action `report`). */
  turnstileToken: z.string().min(1).max(2048),
};

/** §5: what is reported. A seller by their public code; a feedback report names the reporting team's shop. */
export const reportInput = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("listing"), targetId: uuid, ...common }).strict(),
    z.object({ kind: z.literal("offer"), targetId: uuid, ...common }).strict(),
    z
      .object({ kind: z.literal("seller"), sellerCode: z.string().regex(SELLER_CODE), ...common })
      .strict(),
    z.object({ kind: z.literal("feedback"), targetId: uuid, shopId: uuid, ...common }).strict(),
  ])
  .refine((r) => reportReasonAllowed(r.kind, r.reason), {
    message: "Choose a reason.",
    path: ["reason"],
  });
export type ReportInput = z.output<typeof reportInput>;

const reason = text(ACTION_REASON_MAX)
  .refine((s) => s === "" || codePoints(s) >= ACTION_REASON_MIN, {
    message: `Give a reason of ${String(ACTION_REASON_MIN)}–${String(ACTION_REASON_MAX)} characters.`,
  })
  .transform((s) => (s === "" ? null : s))
  .optional()
  .transform((s) => s ?? null);

export const REASON_REQUIRED = "Give the reason the seller will see.";

/** §4.2: a moderator's decision on the version of the item they read (a stale one is refused as "changed"). */
export const decideInput = z
  .object({
    itemId: uuid,
    action: z.enum(DECISION_ACTIONS),
    reason,
    expectedVersion: z.number().int().min(1).max(2_147_483_647),
  })
  .strict()
  .refine((d) => !reasonRequired(d.action) || d.reason !== null, {
    message: REASON_REQUIRED,
    path: ["reason"],
  });
export type DecideInput = z.output<typeof decideInput>;

/** §4.3: the seller's one appeal per action (D5). */
export const appealInput = z
  .object({
    actionId: uuid,
    text: text(APPEAL_TEXT_MAX).refine((s) => s.length > 0, {
      message: "Tell us why the decision should change.",
    }),
  })
  .strict();
export type AppealInput = z.output<typeof appealInput>;

/** D5: a different moderator grants or denies; a denial gives its reason. */
export const appealDecideInput = z
  .object({ appealId: uuid, grant: z.boolean(), reason })
  .strict()
  .refine((d) => d.grant || d.reason !== null, { message: REASON_REQUIRED, path: ["reason"] });
export type AppealDecideInput = z.output<typeof appealDecideInput>;

/** D11: "Open by link": a listing's or seller's address, or the bare id or code. */
export const onSightInput = z.object({ ref: z.string().max(400) }).strict();
export const ON_SIGHT_UNKNOWN = "Paste a listing or seller link from the Marketplace.";

export type OnSightRef =
  { kind: "listing"; listingId: string } | { kind: "seller"; sellerCode: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The listing or seller a pasted link, path, id or code names; null for anything else. */
export function parseOnSightRef(raw: string): OnSightRef | null {
  let path = raw.trim();
  if (path === "") return null;
  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname;
    } catch {
      return null;
    }
  }
  path = path.replace(/\/+$/, "");
  const parts = path.split("/").filter(Boolean);
  const [first, second, third] = parts;
  if (parts.length === 2 && first === "market" && second) return asListing(second);
  if (parts.length === 3 && first === "market" && second === "sellers" && third)
    return asSeller(third);
  if (parts.length === 1 && first) return asListing(first) ?? asSeller(first);
  return null;
}

const asListing = (s: string): OnSightRef | null => {
  const id = s.toLowerCase();
  return UUID.test(id) ? { kind: "listing", listingId: id } : null;
};
const asSeller = (s: string): OnSightRef | null =>
  SELLER_CODE.test(s) ? { kind: "seller", sellerCode: s } : null;
