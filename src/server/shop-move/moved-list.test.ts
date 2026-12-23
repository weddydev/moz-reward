import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  changesSince,
  type MovedList,
  MovedListError,
  openMovedList,
  type Rights,
  sealMovedList,
} from "./moved-list";

/** fu-B-p601tool step C: the list `reconcile` compares with (plan §8 [2]). Generated people only. */
const KEY = Buffer.alloc(32, 7);
const SHOP = "01900000-0000-7000-8000-0000000000aa";
const ZOE = "01900000-0000-7000-8000-000000000001";
const LEE = "01900000-0000-7000-8000-000000000002";

const rights = (id: string, over: Partial<Rights> = {}): Rights => ({
  id,
  erased: false,
  blocked: false,
  email: "zoe.obrien@example.test",
  profile: '["Zoë O’Brien",null]',
  request: "",
  mute: "m1:false",
  left: "m1:false",
  marketing: "m1:false",
  categories: "true,true,true",
  ...over,
});
/** A list from before `excluded`, properly sealed: it must be refused, never read as "nobody objected". */
const oldList = (key: Buffer): string => {
  const body = JSON.stringify({ format: 1, shops: [SHOP], people: [] });
  return `${body}\n${createHmac("sha256", key).update(`moved-list\n${body}`).digest("hex")}\n`;
};
const text = sealMovedList(KEY, {
  shops: [SHOP],
  people: [rights(ZOE), rights(LEE)],
  excluded: [],
});
const list = (): MovedList => openMovedList(KEY, text);

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (e) {
    if (e instanceof MovedListError) return e.message;
  }
  throw new Error("not refused");
}

describe("[P6-01] the list of moved people", () => {
  it("[P6-01] a list of the form without `excluded` is refused, though its seal is right", () => {
    expect(() => openMovedList(KEY, oldList(KEY))).toThrow(/planned form/);
    expect(openMovedList(KEY, text).excluded).toEqual([]);
  });

  it("holds ids and fingerprints, no personal data", () => {
    expect(list().shops).toEqual([SHOP]);
    expect(list().people.map((p) => p.id)).toEqual([ZOE, LEE]);
    for (const secret of ["zoe", "Zoë", "O’Brien", "example.test", "true,true"])
      expect(text).not.toContain(secret);
  });

  it("gives two people with the same answers different fingerprints, and depends on the key", () => {
    const [a, b] = list().people;
    expect(a!.email).not.toBe(b!.email);
    expect(a!.mute).not.toBe(a!.left);
    const otherKey = Buffer.alloc(32, 8);
    const other = openMovedList(
      otherKey,
      sealMovedList(otherKey, { shops: [SHOP], people: [rights(ZOE)], excluded: [] }),
    );
    expect(other.people[0]!.email).not.toBe(a!.email);
  });

  it("is refused when changed, cut, re-ordered into another form, or sealed with another key", () => {
    const why = "the list was altered, cut short, or belongs to another environment";
    expect(refusal(() => openMovedList(Buffer.alloc(32, 8), text))).toBe(why);
    expect(refusal(() => openMovedList(KEY, text.replace(LEE, ZOE)))).toBe(why);
    expect(refusal(() => openMovedList(KEY, text.slice(0, -10)))).toBe(why);
    expect(refusal(() => openMovedList(KEY, ""))).toBe(why);
    expect(refusal(() => openMovedList(KEY, text + text))).toBe(why);
  });

  it("nothing changed → no kinds; each change is named, and only it", () => {
    const [zoe] = list().people;
    expect(changesSince(KEY, zoe!, rights(ZOE))).toEqual([]);
    const cases: [Partial<Rights>, string][] = [
      [{ email: "new@example.test" }, "email"],
      [{ profile: '["Zoë Lee",null]' }, "profile"],
      [{ request: "r1" }, "request"],
      [{ mute: "m1:true" }, "mute"],
      [{ left: "m1:true" }, "left"],
      [{ marketing: "m1:true" }, "marketing"],
      [{ categories: "false,true,true" }, "categories"],
      [{ blocked: true }, "block"],
    ];
    for (const [change, kind] of cases)
      expect(changesSince(KEY, zoe!, rights(ZOE, change))).toEqual([kind]);
    expect(changesSince(KEY, zoe!, rights(ZOE, { mute: "m1:true", email: "x" }))).toEqual([
      "email",
      "mute",
    ]);
  });

  it("an erased or deleted account is reported as erased alone", () => {
    const [zoe] = list().people;
    expect(
      changesSince(KEY, zoe!, rights(ZOE, { erased: true, email: "gone", blocked: true })),
    ).toEqual(["erased"]);
    expect(changesSince(KEY, zoe!, undefined)).toEqual(["erased"]);
  });
});
