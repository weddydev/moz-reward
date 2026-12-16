import { describe, expect, it } from "vitest";
import { DEMO_BREW_OWNER_ID, DEMO_MODERATOR_ID, DEMO_OTHER_ACCOUNT_IDS } from "@/server/demo-ids";
import { demoPasskeyExempt } from "./demo-passkey";

const DEMO_ADMIN_OWNER = DEMO_OTHER_ACCOUNT_IDS.adminOwner;
const OTHER_OWNER = "0199d3e0-1234-7000-8000-00000000abcd";

describe("[P5-07] the demo admin owner's passkey exemption (human 16 Dec 2026, TEMPORARY T-21)", () => {
  it("(a) staging + the seeded demo admin owner → exempt (also in local and test, where the demo seed runs)", () => {
    for (const env of ["staging", "local", "test"])
      expect(demoPasskeyExempt(env, DEMO_ADMIN_OWNER), env).toBe(true);
  });

  it("(b) staging + any other account → not exempt, demo shop owner and other demo admins included", () => {
    for (const id of [
      OTHER_OWNER,
      DEMO_BREW_OWNER_ID,
      DEMO_MODERATOR_ID,
      DEMO_OTHER_ACCOUNT_IDS.adminSupport,
    ])
      expect(demoPasskeyExempt("staging", id), id).toBe(false);
  });

  it("(c) production + the demo admin owner's id → not exempt", () => {
    expect(demoPasskeyExempt("production", DEMO_ADMIN_OWNER)).toBe(false);
  });

  it("(d) an unknown, missing or oddly cased environment → not exempt (fails closed)", () => {
    for (const env of [
      undefined,
      "",
      "Staging",
      "STAGING",
      " staging",
      "prod",
      "development",
      "dev",
    ])
      expect(demoPasskeyExempt(env, DEMO_ADMIN_OWNER), String(env)).toBe(false);
  });

  it("matches the id exactly (no case folding, no prefix match)", () => {
    expect(demoPasskeyExempt("staging", DEMO_ADMIN_OWNER.toUpperCase())).toBe(false);
    expect(demoPasskeyExempt("staging", `${DEMO_ADMIN_OWNER} `)).toBe(false);
    expect(demoPasskeyExempt("staging", DEMO_ADMIN_OWNER.slice(0, -1))).toBe(false);
  });
});
