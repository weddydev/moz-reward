import { z } from "zod";
import { ANNOUNCEMENT_LIMITS as L } from "@/lib/announcements";
import { codePoints } from "@/lib/offers/rules";

/**
 * Inputs of the Announcements actions (P3-08). Strict objects, ids lower-cased; the shop is checked against the
 * session. Lengths count code points, as the CHECKs do. A scheduled send names a UK date and time; the service turns
 * it into UTC and refuses a time that doesn't exist, has passed or is more than 30 days ahead.
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

const text = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `Add ${label}.`)
    .refine((s) => codePoints(s) <= max, `Use ${String(max)} characters or fewer.`);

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
