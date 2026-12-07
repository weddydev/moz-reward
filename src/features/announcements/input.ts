import { z } from "zod";
import { ANNOUNCEMENT_LIMITS as L } from "@/lib/announcements";
import { plainReplyText } from "@/lib/notification-inbox";
import { codePoints } from "@/lib/offers/rules";

/**
 * Inputs of the Announcements actions (P3-08). Strict objects, ids lower-cased; the shop is checked against the
 * session. Lengths count code points, as the CHECKs do. A scheduled send names a UK date and time; the service turns
 * it into UTC and refuses a time that doesn't exist, has passed or is more than 30 days ahead.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

/**
 * A shop's text as the inbox will show it (P3-C close security L3): a raw length bound first (no code-point count of a
 * huge string), then control and bidi characters out (a member's inbox can't be reordered around it), then trimmed.
 */
const text = (max: number, label: string) => {
  const tooLong = `Use ${String(max)} characters or fewer.`;
  return z
    .string()
    .max(max * 2, tooLong)
    .transform(plainReplyText)
    .pipe(
      z
        .string()
        .min(1, `Add ${label}.`)
        .refine((s) => codePoints(s) <= max, tooLong),
    );
};

const when = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("now") }).strict(),
  z
    .object({
      kind: z.literal("at"),
      day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date."),
      time: z.string().regex(/^\d{2}:\d{2}$/, "Pick a time."),
    })
    .strict(),
]);

export const scheduleAnnouncementInput = z
  .object({
    shopId: uuid,
    title: text(L.title, "a title"),
    body: text(L.body, "a message"),
    offerId: uuid.nullable(),
    adultsOnly: z.boolean().default(false),
    when,
  })
  .strict();

export const cancelAnnouncementInput = z.object({ shopId: uuid, announcementId: uuid }).strict();
