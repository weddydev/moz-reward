import { describe, expect, it } from "vitest";
import { type ClaimFacts, claimState, claimStep, limitsText } from "./claims";

const facts = (over: Partial<ClaimFacts> = {}): ClaimFacts => ({
  open: true,
  member: true,
  claims: [],
  perCustomer: 1,
  stockLimit: null,
  claimedCount: 0,
  ...over,
});
const unused = { id: "a", confirmed: false };
const used = { id: "b", confirmed: true };

describe("[P3-06] what the offer page offers", () => {
  it.each<[string, Partial<ClaimFacts>, object]>([
    ["a member claims", {}, { kind: "claim" }],
    ["a non-member joins first", { member: false }, { kind: "join" }],
    ["an unused claim shows its code", { claims: [unused] }, { kind: "show", claimId: "a" }],
    [
      "also when the offer has run out",
      { claims: [unused], stockLimit: 1, claimedCount: 1 },
      { kind: "show", claimId: "a" },
    ],
    [
      "after leaving, its code needs a rejoin",
      { claims: [unused], member: false },
      { kind: "join" },
    ],
    ["used up", { claims: [used] }, { kind: "used" }],
    ["the shop allows another", { claims: [used], perCustomer: 2 }, { kind: "claim" }],
    ["out of stock", { stockLimit: 5, claimedCount: 5 }, { kind: "all-claimed" }],
    [
      "out of stock before joining",
      { member: false, stockLimit: 5, claimedCount: 5 },
      { kind: "all-claimed" },
    ],
    ["the last unit can be claimed", { stockLimit: 5, claimedCount: 4 }, { kind: "claim" }],
    ["a paused shop takes no claims", { open: false, claims: [unused] }, { kind: "paused" }],
  ])("[P3-06] %s", (_name, over, step) => {
    expect(claimStep(facts(over))).toEqual(step);
  });
});

it.each([
  [1, null, "One per customer"],
  [3, null, "Up to 3 per customer"],
  [1, 1_000, "One per customer · 1,000 in total"],
])("[P3-06] limits %s / %s read %s", (claimsPerCustomer, stockLimit, text) => {
  expect(limitsText({ claimsPerCustomer, stockLimit })).toBe(text);
});

describe("[P3-06] a claim in the list", () => {
  const now = new Date("2026-12-04T12:00:00Z");
  const offer = { status: "live" as const, endsAt: new Date(now.getTime() + 1) };
  const claim = { confirmedAt: null, member: true, offer };
  it.each<[string, Parameters<typeof claimState>[0], string]>([
    ["ready until the last moment", claim, "ready"],
    ["expired at its end", { ...claim, offer: { ...offer, endsAt: now } }, "expired"],
    ["ended early", { ...claim, offer: { ...offer, status: "ended" } }, "expired"],
    ["removed offers are gone", { ...claim, offer: null }, "gone"],
    ["used stays used after a removal", { ...claim, confirmedAt: now, offer: null }, "used"],
    ["left the shop", { ...claim, member: false }, "left"],
  ])("[P3-06] %s", (_name, c, state) => {
    expect(claimState(c, now)).toBe(state);
  });
});
