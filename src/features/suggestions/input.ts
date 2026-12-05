import { z } from "zod";
import { TERMS_INPUT } from "@/features/offers/input";
import { codePoints } from "@/lib/offers/rules";
import { SUGGESTION_LIMITS as L } from "@/lib/suggestions";

/**
 * Inputs of the Suggestions actions (P3-10). Strict objects, ids lower-cased; the shop is checked against the session.
 * A draft is a private offer's text plus how many days it runs from Send (lengths count code points, as the CHECKs).
 */
const uuid = z.uuid().transform((id) => id.toLowerCase());

const text = (max: number, label: string) =>
  z
    .string()
    .trim()
    .min(1, `Add ${label}.`)
    .refine((s) => codePoints(s) <= max, `Use ${String(max)} characters or fewer.`);

export const suggestionDraftInput = z
  .object({
    title: text(L.title, "a title"),
    description: text(L.description, "a description"),
    terms: TERMS_INPUT,
    validDays: z
      .number()
      .int()
      .min(L.minDays, "An offer runs for at least a day.")
      .max(L.maxDays, "An offer can run for up to 30 days."),
  })
  .strict();

/** Send (no `edit`) or Edit and send (`edit` replaces the draft). */
export const sendSuggestionInput = z
  .object({ shopId: uuid, suggestionId: uuid, edit: suggestionDraftInput.nullable() })
  .strict();

export const skipSuggestionInput = z.object({ shopId: uuid, suggestionId: uuid }).strict();

/** The threshold and both templates (null: the default template). */
export const suggestionSettingsInput = z
  .object({
    shopId: uuid,
    winbackDays: z.union([z.literal(30), z.literal(60), z.literal(90)]),
    templates: z
      .object({
        birthday: suggestionDraftInput.nullable(),
        winback: suggestionDraftInput.nullable(),
      })
      .strict(),
  })
  .strict();
