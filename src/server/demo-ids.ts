import "server-only";

/**
 * The fixed ids the demo seed and `ownerScopeForDemoSeed` share (P3-14 step B2, security design check item 1): the
 * authz layer must not import `db/demo-seed`, so the two values live here. Brew & Bloom Café is the only demo shop
 * with an owner, Maya Bloom (`DEMO_ACCOUNTS` key `owner`).
 */
export const DEMO_BREW_SHOP_ID = "0199d3e0-0000-7000-8000-000000000011";
export const DEMO_BREW_OWNER_ID = "0199d3e0-0000-7000-8000-000000000003";

/** The demo customer (Aisha Khan, `DEMO_ACCOUNTS` key `customer`). */
export const DEMO_CUSTOMER_ID = "0199d3e0-0000-7000-8000-000000000001";
/** The demo moderator (`DEMO_ACCOUNTS` key `admin-moderator`): the market seed decides as this account (P4-10 D1). */
export const DEMO_MODERATOR_ID = "0199d3e0-0000-7000-8000-000000000006";
/** The demo customer's invited friends (`DEMO_FRIENDS`, P3-11). Ria's id equals the shop's above: another table. */
export const DEMO_FRIEND_IDS = {
  ria: "0199d3e0-0000-7000-8000-000000000011",
  sam: "0199d3e0-0000-7000-8000-000000000012",
} as const;
/** Brew & Bloom regulars (`DEMO_MEMBERS`, P3-14) who play Stack the Gold in the market seed (P4-10 D1). */
export const DEMO_PLAYER_IDS = {
  leah: "0199d3e0-0000-7000-8000-000000000031",
  hannah: "0199d3e0-0000-7000-8000-000000000033",
  zara: "0199d3e0-0000-7000-8000-000000000035",
  gareth: "0199d3e0-0000-7000-8000-000000000036",
} as const;
/** P4-10 D1: seed-only marketplace sellers (invented people, no credential; they never sign in). */
export const DEMO_SELLER_IDS = {
  leo: "0199d3e0-0000-7000-8000-000000000041",
  priya: "0199d3e0-0000-7000-8000-000000000042",
  jon: "0199d3e0-0000-7000-8000-000000000043",
  nadia: "0199d3e0-0000-7000-8000-000000000044",
} as const;

/** The other demo sign-ins (`DEMO_ACCOUNTS`: staff, the admin owner, support and finance). */
export const DEMO_OTHER_ACCOUNT_IDS = {
  staff: "0199d3e0-0000-7000-8000-000000000002",
  adminOwner: "0199d3e0-0000-7000-8000-000000000004",
  adminSupport: "0199d3e0-0000-7000-8000-000000000005",
  adminFinance: "0199d3e0-0000-7000-8000-000000000007",
} as const;
/** The Brew & Bloom regulars (`DEMO_MEMBERS`) who don't play in the market seed. */
export const DEMO_OTHER_MEMBER_IDS = {
  owen: "0199d3e0-0000-7000-8000-000000000032",
  daniel: "0199d3e0-0000-7000-8000-000000000034",
} as const;

/**
 * Every demo person's user id (P4-10 D2 security review MEDIUM 1): the demo accounts, the friends, the regulars and the
 * Market's sellers. `removeListingPhotoFiles` deletes files only under these people's uploads. A frozen array behind
 * a function, so no caller can add to it.
 */
const DEMO_PERSON_ID_LIST: readonly string[] = Object.freeze([
  DEMO_CUSTOMER_ID,
  DEMO_BREW_OWNER_ID,
  DEMO_MODERATOR_ID,
  ...Object.values(DEMO_OTHER_ACCOUNT_IDS),
  ...Object.values(DEMO_FRIEND_IDS),
  ...Object.values(DEMO_PLAYER_IDS),
  ...Object.values(DEMO_OTHER_MEMBER_IDS),
  ...Object.values(DEMO_SELLER_IDS),
]);
export const demoPersonIds = (): readonly string[] => DEMO_PERSON_ID_LIST;
export const isDemoPersonId = (id: unknown): boolean =>
  typeof id === "string" && DEMO_PERSON_ID_LIST.includes(id);

/** Who the market seed may act as (P4-10 D1 security design check A): a closed set of keys, nothing else. */
export type DemoSeedCustomer =
  "aisha" | keyof typeof DEMO_SELLER_IDS | keyof typeof DEMO_PLAYER_IDS;

/**
 * Key → user id for `customerScopeForDemoSeed`. Frozen and without a prototype, so a forged key (`"constructor"`,
 * `"__proto__"`) finds nothing; the mint reads it with `Object.hasOwn` only.
 */
export const DEMO_SEED_CUSTOMER_IDS: Readonly<Record<DemoSeedCustomer, string>> = Object.freeze(
  Object.assign(Object.create(null) as Record<DemoSeedCustomer, string>, {
    aisha: DEMO_CUSTOMER_ID,
    ...DEMO_SELLER_IDS,
    ...DEMO_PLAYER_IDS,
  }),
);
