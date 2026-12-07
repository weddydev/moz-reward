import { describe, expect, it } from "vitest";
import { notificationsInput } from "./input";
import { changedNotifications } from "./notification-changes";

const ALL_ON = {
  notifyRequests: true,
  notifyOwnerApprovals: true,
  notifyFeedback: true,
  weeklyEmail: true,
};
const SHOP = "0199d3e0-0000-7000-8000-000000000011";

describe("[P3-12] notifications save: only the switches the owner changed (P3-D close QA Q1)", () => {
  it("sends only what differs from the last save, so a stale tab can't undo a one-click unsubscribe", () => {
    expect(changedNotifications(ALL_ON, { ...ALL_ON, notifyFeedback: false })).toEqual({
      notifyFeedback: false,
    });
    expect(changedNotifications(ALL_ON, ALL_ON)).toEqual({});
    expect(
      changedNotifications(ALL_ON, { ...ALL_ON, weeklyEmail: false, notifyRequests: false }),
    ).toEqual({ weeklyEmail: false, notifyRequests: false });
  });

  it("the action takes any of the four switches, but not none and nothing else", () => {
    expect(notificationsInput.safeParse({ shopId: SHOP, notifyFeedback: false }).success).toBe(
      true,
    );
    expect(notificationsInput.safeParse({ shopId: SHOP, ...ALL_ON }).success).toBe(true);
    expect(notificationsInput.safeParse({ shopId: SHOP }).success).toBe(false);
    expect(notificationsInput.safeParse({ shopId: SHOP, notifyFeedback: "no" }).success).toBe(
      false,
    );
    expect(
      notificationsInput.safeParse({ shopId: SHOP, weeklyEmail: true, extra: 1 }).success,
    ).toBe(false);
  });
});
