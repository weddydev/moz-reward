import { z } from "zod";
import { KIT_KINDS } from "@/lib/kit";

/** P2-06 QR & NFC kit action inputs (the shop comes from the URL; the session and RLS decide access). */
const uuid = z.uuid();

export const kitShopInput = z.object({ shopId: uuid }).strict();
export const tagReplacementInput = z.object({ shopId: uuid, tagId: uuid }).strict();
export const kitFileInput = z.object({ shopId: uuid, kind: z.enum(KIT_KINDS) }).strict();
