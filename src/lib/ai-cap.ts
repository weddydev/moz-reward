/** AI review help's daily spend cap (P3-02), in whole pence. Shared by the admin card and the server. */
export const AI_CAP_MAX_PENCE = 2000;
/** Stored when the flag is first switched on and no cap is stored yet. */
export const AI_CAP_DEFAULT_PENCE = 200;

/** A stored cap. Missing or invalid counts as 0, so nothing is spent on a value nobody set. */
export function parseAiCap(value: unknown): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= AI_CAP_MAX_PENCE
    ? value
    : 0;
}
