import { describe, expect, it } from "vitest";
import { suspendCustomerFits } from "./flags";

describe("[P4-09] the Suspend customer fit (FOLLOWUPS fu-B-p408 security review L2)", () => {
  const base = {
    status: "open",
    subjectUserId: "00000000-0000-4000-8000-000000000001",
    subjectOnTeam: false,
    subjectIsAdmin: false,
  } as const;

  it("[P4-09] fits an open flag naming a plain customer", () => {
    expect(suspendCustomerFits(base)).toBe(true);
  });

  it("[P4-09] never fits an admin subject, a team subject, no subject or a closed flag", () => {
    expect(suspendCustomerFits({ ...base, subjectIsAdmin: true })).toBe(false);
    expect(suspendCustomerFits({ ...base, subjectOnTeam: true })).toBe(false);
    expect(suspendCustomerFits({ ...base, subjectUserId: null })).toBe(false);
    for (const status of ["confirmed", "dismissed"])
      expect(suspendCustomerFits({ ...base, status })).toBe(false);
  });
});
