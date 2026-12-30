/**
 * IC-4: what the join sheet must ask this customer at this shop. The server works it out twice from the same rule:
 * for the sheet (`joinAsks`) and again for the join itself (`prepareJoin`, `joinShop`), which is what decides.
 */
export type JoinAsks = {
  /** No profile yet: name, mobile and birthday are asked too. */
  needsProfile: boolean;
  /**
   * The Terms of Use version to agree to: show the box, unticked, and send this value back as `termsVersion` once it
   * is ticked. Null: already agreed (or a current member), so no box.
   */
  termsVersion: string | null;
  /**
   * - `none`: ask nothing about age.
   * - `over13`: the "I am 13 or over" box. If the mobile typed isn't a UK one, the server answers VALIDATION with
   *   `fieldErrors.born`: ask for the birth month and year instead of the box.
   * - `adult`: ask for the birth month and year, send it as `born`.
   * - `locked`: an under-18 answer less than 12 months old: show `refusal`, not the question.
   */
  age: "none" | "over13" | "adult" | "locked";
  /** The words of the refusal when `age` is `locked`. */
  refusal: string | null;
};

/** An open page from before the terms box (or before the terms changed) sent a join without them. */
export const RELOAD_TO_JOIN = "Please reload the page and try again.";

/** A mobile number (E.164) from outside the UK: its owner must be 18 or over, at a UK shop too. */
export const isForeignNumber = (e164: string | null): boolean =>
  e164 !== null && !e164.startsWith("+44");
