import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetUpdateHolds, holdUpdates, subscribeUpdateHold, updatesHeld } from "./update-hold";

afterEach(() => {
  __resetUpdateHolds();
});

describe("[P5-02] update holds (PRODUCT §18: no update toast or reload during these flows)", () => {
  it("[P5-02] held while any flow is open, free when the last one closes", () => {
    expect(updatesHeld()).toBe(false);
    const redeem = holdUpdates("redeem-code");
    const moment = holdUpdates("celebration");
    redeem();
    expect(updatesHeld()).toBe(true);
    moment();
    expect(updatesHeld()).toBe(false);
  });

  it("[P5-02] two holds of one flow count separately (a panel reopening while the old one closes)", () => {
    const first = holdUpdates("approve-panel");
    const second = holdUpdates("approve-panel");
    first();
    expect(updatesHeld()).toBe(true);
    second();
    expect(updatesHeld()).toBe(false);
  });

  it("[P5-02] releasing twice never frees someone else's hold", () => {
    const a = holdUpdates("member-scanner");
    holdUpdates("pending-request");
    a();
    a();
    expect(updatesHeld()).toBe(true);
  });

  it("[P5-02] listeners hear only a change between held and free, and stop after unsubscribing", () => {
    const heard = vi.fn();
    const stop = subscribeUpdateHold(heard);
    const a = holdUpdates("redeem-code");
    const b = holdUpdates("celebration");
    expect(heard).toHaveBeenCalledTimes(1);
    a();
    expect(heard).toHaveBeenCalledTimes(1);
    b();
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    holdUpdates("redeem-code");
    expect(heard).toHaveBeenCalledTimes(2);
  });
});
