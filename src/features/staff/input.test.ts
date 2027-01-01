import { describe, expect, it } from "vitest";
import { stepUpInput } from "./input";

const SHOP = "01980000-0000-7000-8000-000000000001";

describe("[P5-14] the team page's step-up names what it is for", () => {
  it("[P5-14] each of the two purposes passes, and none or another one is refused", () => {
    const parse = (purpose?: string) =>
      stepUpInput.safeParse({ shopId: SHOP, code: "123456", ...(purpose ? { purpose } : {}) });
    expect(parse("staff-role").data?.purpose).toBe("staff-role");
    expect(parse("staff-reveal").data?.purpose).toBe("staff-reveal");
    expect(parse().error?.issues.map((i) => i.path.join("."))).toEqual(["purpose"]);
    expect(parse("admin-role").success).toBe(false);
  });
});
