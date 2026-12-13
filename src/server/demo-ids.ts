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
/** The demo customer's invited friends (`DEMO_FRIENDS`, P3-11). */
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
