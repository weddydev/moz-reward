import type { StartEligibility } from "@/lib/game/rewards";
import type { GameStartShop, SubmitAnswer } from "./types";

/**
 * Stack the Gold's reward and rank lines (P4-07 plan §3–§4; COMPLIANCE §5: free to play, and nothing is promised
 * that the game doesn't pay). Pure, so every state is unit-tested; the screens only place them.
 */

export type CopyShop = Pick<GameStartShop, "name" | "offer" | "status">;

const plays = (n: number): string => `${String(n)} rewarded ${n === 1 ? "play" : "plays"}`;
const bars = (n: number): string => `${String(n)} ${n === 1 ? "bar" : "bars"}`;

/** The start screen's line for the picked shop (`null` = Practice), said before play. */
export function startLine(shop: CopyShop | null, playsLeftToday: number): string | null {
  if (!shop) return "Practice: no rewards and no leaderboard";
  switch (shop.status) {
    case "eligible":
      return shop.offer
        ? `Stack ${bars(shop.offer.threshold)} for +${String(shop.offer.bonusGold)} gold at ${shop.name} (once a day) · ${plays(playsLeftToday)} left today`
        : null;
    case "used_up":
      return "Rewarded plays used up today: this one is practice";
    case "earned_today":
      return `Today's bonus at ${shop.name} is earned: this one is for the board`;
    case "staff":
      return `You're on the team at ${shop.name}: games here are for the board`;
    case "off":
      return null;
  }
}

/**
 * Said when Play is pressed for a shop the screen showed as rewarded, and the server's start says otherwise (the
 * daily bonus earned on another tab, the plays used up, the shop's rewards switched off): the game still starts, and
 * the player hears why it isn't rewarded (P4-B close review C7). `null` when nothing changed.
 */
export function startChangedLine(
  shop: Pick<CopyShop, "name"> | null,
  expected: StartEligibility,
  reason: StartEligibility | "practice",
): string | null {
  if (!shop || expected !== "eligible" || reason === "eligible" || reason === "practice")
    return null;
  switch (reason) {
    case "used_up":
      return "This game is practice: today's rewarded plays are used up";
    case "earned_today":
      return `This game is for the board: today's bonus at ${shop.name} is already earned`;
    case "staff":
      return `This game is for the board: you're on the team at ${shop.name}`;
    case "off":
      return `This game is for the board: ${shop.name} isn't giving game rewards right now`;
  }
}

/**
 * Game over's line for the next game (Play again skips the start screen, so it is said here, before play), with
 * one colon at most (P4-B close D10). `null` when the shop gives no reward.
 */
export function nextLine(shop: CopyShop, playsLeftToday: number): string | null {
  switch (shop.status) {
    case "eligible": {
      const line = startLine(shop, playsLeftToday);
      return line ? `Next game: ${line}` : null;
    }
    case "used_up":
      return "Next game is practice: today's rewarded plays are used up";
    case "earned_today":
      return `Next game is for the board: today's bonus at ${shop.name} is already earned`;
    case "staff":
      return `Next game is for the board: you're on the team at ${shop.name}`;
    case "off":
      return null;
  }
}

/** The weekly rank for the picked shop (C-306): shown only to a player on the board. */
export function rankLine(
  shopName: string | null,
  optedIn: boolean,
  rank: number | null,
): string | null {
  if (!shopName) return null;
  if (!optedIn) return "Join the leaderboard to see your rank";
  return rank === null
    ? `No score this week at ${shopName} yet`
    : `#${String(rank)} this week at ${shopName}`;
}

/** Where a finished game's score stands. */
export type SendState =
  | { kind: "sending" }
  /** Kept on the device: sent on the next online moment, and before the next game starts. */
  | { kind: "kept" }
  /** The start never reached the server: a local practice game, not sent. */
  | { kind: "offline" }
  /** Over the server's age limit since its start: can't count, not sent (P4-B close C1). */
  | { kind: "expired" }
  /** Signed out before it was sent: kept, sent once signed in again (P4-B close Q4). */
  | { kind: "signin" }
  | { kind: "answer"; answer: SubmitAnswer };

/** The game-over reward and rank lines. */
export function overLines(
  state: SendState,
  ctx: { shopName: string | null; offer: { threshold: number; bonusGold: number } | null },
): { reward: string | null; rank: string | null } {
  switch (state.kind) {
    case "sending":
      return { reward: "Sending your score…", rank: null };
    case "kept":
      return { reward: "Your score will be sent when you're back online", rank: null };
    case "offline":
      return { reward: "Offline practice: this game isn't recorded", rank: null };
    case "expired":
      return { reward: "This game took too long to count", rank: null };
    case "signin":
      return { reward: "You've been signed out. Sign in again to send this score", rank: null };
    case "answer":
      break;
  }
  const a = state.answer;
  if (a.status === "unverified") return { reward: "We couldn't verify this score", rank: null };
  if (a.status === "superseded")
    return { reward: "This game was replaced by a newer one", rank: null };
  const rank =
    ctx.shopName && a.weeklyRank !== null
      ? `#${String(a.weeklyRank)} this week at ${ctx.shopName}`
      : null;
  let reward: string | null = null;
  if (a.reward === "coming" && ctx.offer)
    reward = `+${String(ctx.offer.bonusGold)} gold on its way`;
  else if (a.reward === "already_today" && ctx.shopName)
    reward = `Today's bonus at ${ctx.shopName} is already earned`;
  else if (a.reward === "below_threshold" && ctx.offer)
    reward = `Stack ${bars(ctx.offer.threshold)} for +${String(ctx.offer.bonusGold)} gold next time`;
  return { reward, rank };
}
