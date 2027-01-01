import type * as WipeStage from "./wipe-stage";

/** What the links and the page content call of the card → shop gold wipe (`wipe-stage.ts`). */
export type WipePlayer = Pick<
  typeof WipeStage,
  "liftCover" | "openWipe" | "returnWipe" | "settleWipe" | "startWipe" | "wipeBack"
>;

let player: WipePlayer | null = null;

/** `registerWipeStage` sets it with the stage, and it stays: a wipe can outlive its stage. */
export function setWipePlayer(p: WipePlayer): void {
  player = p;
}

/**
 * The wipe where it can play (the customer shell mounts its stage), else null: shared links and page content reach it
 * through here, so the shop and admin portals, which never wipe, don't ship its code (about 7 KB gzip).
 */
export const wipePlayer = (): WipePlayer | null => player;
