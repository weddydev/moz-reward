import type { LegalPage } from "./types";

/**
 * Game Rules for Stack the Gold (COMPLIANCE §5, §8; Gambling Act 2005; P5-05). A draft for the solicitor (H-15, H-74).
 * Linked from the game's start screen and the leaderboard (C-310); a production shop can't switch game rewards on while
 * this page is missing or still a draft (C-308, `gameRulesProblem` in services/flags.ts). The daily play count and the
 * bonus bounds are platform settings an admin can change (P4-09), so the page states the rules, not today's numbers.
 */
export const GAME_RULES: LegalPage = {
  slug: "game-rules",
  title: "Game Rules",
  summary:
    "How Stack the Gold works: free to play, skill only, small gold bonuses from some shops, and a weekly leaderboard with no prizes.",
  updated: "13 Dec 2026",
  version: "2026-12-13",
  draft: true,
  sections: [
    {
      heading: "Free to play",
      blocks: [
        {
          kind: "list",
          items: [
            "Stack the Gold is free to play. There is no purchase, no payment and no gold or points staked to play, and you can't buy extra plays.",
            "You need a Moz Rewards account. The game may be paused at times; while it is, it isn't shown.",
          ],
        },
      ],
    },
    {
      heading: "How to play",
      blocks: [
        {
          kind: "p",
          text: "A gold bar slides across the stack. Tap to drop it: the part that overlaps the bar below stays, and the overhang falls away. The bar speeds up as the stack grows. The game ends when a bar misses the stack. Your score is the number of bars stacked. It is a game of skill: luck never decides a bonus, and there are no random prize draws.",
        },
      ],
    },
    {
      heading: "Playing for a shop",
      blocks: [
        {
          kind: "list",
          items: [
            "Before you play, choose one of the shops you have joined, or Practice. A practice game counts for nothing.",
            "Some shops give a small gold bonus for reaching a score they set. The bonus is paid at most once per day per shop, as gold towards that shop's rewards. The start screen shows the score needed and the bonus.",
            "Only a limited number of plays each day (UK time) can earn a bonus; the start screen shows how many you have left. After that you can keep playing for fun.",
            "A shop's bonus is not available while the shop is suspended or closed, or if you work at that shop.",
            "Each game is started and checked by our server. A score that isn't possible, or a game sent from a changed app, is not counted and may be flagged for review. Cheating can lose the bonus and your account.",
          ],
        },
      ],
    },
    {
      heading: "The leaderboard",
      blocks: [
        {
          kind: "list",
          items: [
            "Each shop has a weekly leaderboard, Monday to Sunday (UK time), of its members' best scores.",
            "You appear only if you switch on Show me on leaderboards (off until you do). Switching it off takes you off every leaderboard at once.",
            'Players who have confirmed they are 18 or over show as their first name and last initial; everyone else shows as an anonymous name such as "Stacker 4821".',
            "The leaderboard has no prizes.",
          ],
        },
        {
          kind: "see",
          text: "What we keep about your games: Privacy Policy",
          slug: "privacy-policy",
        },
      ],
    },
  ],
};
