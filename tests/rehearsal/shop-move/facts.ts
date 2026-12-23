import { readFileSync, writeFileSync } from "node:fs";
import { setDbProcess } from "@/server/db/client";

/** What the steps of one rehearsal tell each other, in a file of the rehearsal's own folder. Generated people only. */
export type Facts = {
  /** The shops that move, and their ids. */
  readonly codes: string[];
  readonly shops: string[];
  readonly admin: string;
  readonly objector: string;
  readonly former: string;
  readonly refuser: { userId: string; membershipId: string };
  readonly noOffers: string;
  readonly lapsing: { userId: string; membershipId: string };
  readonly owner: { id: string; name: string; email: string; applicationId: string };
  readonly member: { id: string; phone: string; membershipId: string; shopId: string };
  /** Of people who move, and of those who must not: nothing here may be printed or logged. */
  readonly moved: string[];
  readonly leftOut: string[];
};

const file = (): string => {
  const at = process.env["REHEARSAL_FACTS"];
  if (!at) throw new Error("REHEARSAL_FACTS isn't set: rehearse.sh starts these steps");
  return at;
};
export const readFacts = (): Facts => JSON.parse(readFileSync(file(), "utf8")) as Facts;
export const keepFacts = (facts: Facts): void => {
  writeFileSync(file(), JSON.stringify(facts), { mode: 0o600 });
};

/** Every role pool in one process, as in the integration tests. */
export const openDatabase = (): void => {
  setDbProcess("test");
};
