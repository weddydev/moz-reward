import "server-only";

/**
 * The fixed ids the demo seed and `ownerScopeForDemoSeed` share (P3-14 step B2, security design check item 1): the
 * authz layer must not import `db/demo-seed`, so the two values live here. Brew & Bloom Café is the only demo shop
 * with an owner, Maya Bloom (`DEMO_ACCOUNTS` key `owner`).
 */
export const DEMO_BREW_SHOP_ID = "0199d3e0-0000-7000-8000-000000000011";
export const DEMO_BREW_OWNER_ID = "0199d3e0-0000-7000-8000-000000000003";
