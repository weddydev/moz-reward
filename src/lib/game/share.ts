/**
 * Sharing a Stack the Gold score (P4-06): the Web Share API where there is one, else the link copied. The text
 * holds the score and the game's public link only: no name, shop or account detail (no personal data).
 */
/**
 * The customer closed the share sheet. Defined here, not imported from `@/lib/share-cards`: that module builds zod
 * schemas, and importing it put zod (30 KB gzip) into this route's initial JS (Lighthouse, P4-06).
 */
const isShareCancel = (err: unknown): boolean =>
  err instanceof DOMException && err.name === "AbortError";

export type GameShareNav = {
  share?: (data: ShareData) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
};
export type GameShareResult = "shared" | "cancelled" | "copied" | "failed";

export const gameShareText = (score: number): string =>
  `I stacked ${score.toLocaleString("en-GB")} gold ${score === 1 ? "bar" : "bars"} in Stack the Gold on Moz Rewards.`;

export async function shareScore(
  score: number,
  origin: string,
  nav: GameShareNav,
): Promise<GameShareResult> {
  const text = gameShareText(score);
  const url = `${origin}/game`;
  if (typeof nav.share === "function") {
    try {
      await nav.share({ title: "Stack the Gold", text, url });
      return "shared";
    } catch (err) {
      if (isShareCancel(err)) return "cancelled";
      // Refused (no gesture, a policy): fall through to the copy.
    }
  }
  try {
    if (!nav.clipboard) return "failed";
    await nav.clipboard.writeText(`${text} ${url}`);
    return "copied";
  } catch {
    return "failed";
  }
}
