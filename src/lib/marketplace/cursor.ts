/**
 * Marketplace page cursors (P4-01 step E, plan §4, §9 SHOULD "strict, size-limited cursor schema"): base64url JSON,
 * validated by zod on the way back. The feed's holds the last card's creation time (epoch microseconds, as text) and
 * id; near me's holds only the distance and id (§9 MUST 5: never the buyer's district). Server-side only (Buffer).
 */
import { z } from "zod";

const CURSOR_MAX = 160;
const encoded = z
  .string()
  .max(CURSOR_MAX)
  .regex(/^[A-Za-z0-9_-]+$/);

const feedShape = z.object({ t: z.string().regex(/^\d{1,17}$/), i: z.uuid() }).strict();
const nearShape = z.object({ m: z.number().int().min(0).max(50_000), i: z.uuid() }).strict();

export type FeedCursor = { at: string; id: string };
export type NearCursor = { m: number; id: string };

/** The cursor text an action or a page accepts (shape only; decoding says whether it is one of ours). */
export const cursorText = encoded;

const encode = (v: unknown): string => Buffer.from(JSON.stringify(v), "utf8").toString("base64url");

function decode<T>(text: string, shape: z.ZodType<T>): T | null {
  if (!encoded.safeParse(text).success) return null;
  try {
    const parsed = shape.safeParse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const encodeFeedCursor = (c: FeedCursor): string => encode({ t: c.at, i: c.id });
export const encodeNearCursor = (c: NearCursor): string => encode({ m: c.m, i: c.id });

export function decodeFeedCursor(text: string): FeedCursor | null {
  const v = decode(text, feedShape);
  return v ? { at: v.t, id: v.i } : null;
}

export function decodeNearCursor(text: string): NearCursor | null {
  const v = decode(text, nearShape);
  return v ? { m: v.m, id: v.i } : null;
}
