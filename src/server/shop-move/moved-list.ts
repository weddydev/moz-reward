import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/**
 * TEMPORARY (T-34, removed after P6-01). The list an export leaves on staging's host, so `reconcile` can tell whose
 * rights or choices changed there afterwards (fu-B-p601tool; plan §8 [2]). It holds the moved people's ids and keyed
 * fingerprints, and the ids of whoever said no to the move, nothing readable. First line: JSON; second line: its MAC, so a cut or changed list is refused instead
 * of silently missing someone.
 */
export const RIGHT_KINDS = [
  "email",
  /** Name, phone, the 18+ answer: a correction, or an under-18 answer. */
  "profile",
  /** A data or deletion request, or a complaint. */
  "request",
  "mute",
  /** Left a moved shop, or came back. */
  "left",
  "marketing",
  "categories",
] as const;
type RightKind = (typeof RIGHT_KINDS)[number];
export type ChangeKind = RightKind | "erased" | "block";

/** One person's rights and choices as staging has them now, each as one text. */
export type Rights = {
  readonly id: string;
  readonly erased: boolean;
  /** By anything but `close-sign-in`. Nobody blocked is exported, so an open block is always a change. */
  readonly blocked: boolean;
} & { readonly [K in RightKind]: string };

const MAX_SHOPS = 100;
const MAX_PEOPLE = 200_000;
/** Far above {@link MAX_PEOPLE} real entries' share of a launch-tier list (50,000 people are about 15 MB). */
export const MAX_LIST_BYTES = 80 * 1024 * 1024;
const id = z.uuid().max(36);
const mark = z
  .string()
  .max(22)
  .regex(/^[\w-]{22}$/);
const PERSON = z.strictObject({
  id,
  email: mark,
  profile: mark,
  request: mark,
  mute: mark,
  left: mark,
  marketing: mark,
  categories: mark,
});
const LIST = z.strictObject({
  /** 2: with `excluded`. A list without it is refused, never read as "nobody objected". */
  format: z.literal(2),
  shops: z.array(id).min(1).max(MAX_SHOPS),
  people: z.array(PERSON).max(MAX_PEOPLE),
  /** Who said no to the move (`--exclude-user`): `close-sign-in` never closes them by itself. */
  excluded: z.array(id).max(MAX_PEOPLE),
});
export type MovedPerson = z.infer<typeof PERSON>;
export type MovedList = z.infer<typeof LIST>;

export class MovedListError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MovedListError";
  }
}

const macOf = (key: Buffer, body: string): string =>
  createHmac("sha256", key).update(`moved-list\n${body}`).digest("hex");
/** Bound to the person and the kind, so equal answers don't look equal. */
const fingerprint = (key: Buffer, rights: Rights, kind: RightKind): string =>
  createHmac("sha256", key)
    .update(JSON.stringify([kind, rights.id, rights[kind]]))
    .digest("base64url")
    .slice(0, 22);

export function movedPerson(key: Buffer, rights: Rights): MovedPerson {
  const of = (kind: RightKind) => fingerprint(key, rights, kind);
  return {
    id: rights.id,
    email: of("email"),
    profile: of("profile"),
    request: of("request"),
    mute: of("mute"),
    left: of("left"),
    marketing: of("marketing"),
    categories: of("categories"),
  };
}

export function sealMovedList(
  key: Buffer,
  list: {
    readonly shops: readonly string[];
    readonly people: readonly Rights[];
    readonly excluded: readonly string[];
  },
): string {
  const people = list.people.map((p) => movedPerson(key, p));
  const body = JSON.stringify(
    LIST.parse({ format: 2, shops: [...list.shops], people, excluded: [...list.excluded] }),
  );
  return `${body}\n${macOf(key, body)}\n`;
}

/** Checks the MAC before anything is parsed. */
export function openMovedList(key: Buffer, text: string): MovedList {
  const [body = "", mac = "", ...rest] = text.split("\n");
  const expected = Buffer.from(macOf(key, body));
  const given = Buffer.from(mac);
  if (rest.join("") !== "" || given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new MovedListError("the list was altered, cut short, or belongs to another environment");
  const parsed = LIST.safeParse(JSON.parse(body));
  if (!parsed.success) throw new MovedListError("the list isn't in the planned form");
  return parsed.data;
}

/** What kind of thing changed for one person since the export; `now` is undefined when the account is gone. */
export function changesSince(
  key: Buffer,
  then: MovedPerson,
  now: Rights | undefined,
): ChangeKind[] {
  // An erasure changes everything else too: it is the one thing to carry over.
  if (!now || now.erased) return ["erased"];
  const changed: ChangeKind[] = RIGHT_KINDS.filter((k) => fingerprint(key, now, k) !== then[k]);
  return now.blocked ? [...changed, "block"] : changed;
}
