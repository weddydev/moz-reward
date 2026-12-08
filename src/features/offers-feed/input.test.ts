import { describe, expect, it } from "vitest";
import { nearMeInput } from "./input";

const query = { search: null, category: null, after: null };

describe("[P3-14] nearMeInput", () => {
  it("[P3-14] rounds a device position to 3 decimals on the server too, so a modified client can't send full precision", () => {
    const parsed = nearMeInput.parse({ ...query, from: { lat: 51.507_351_9, lng: -0.127_758_3 } });
    expect(parsed.from).toEqual({ lat: 51.507, lng: -0.128 });
  });

  it("[P3-14] keeps a postcode as typed (trimmed) and still refuses a position out of range", () => {
    expect(nearMeInput.parse({ ...query, from: { postcode: " SW1A 1AA " } }).from).toEqual({
      postcode: "SW1A 1AA",
    });
    expect(nearMeInput.safeParse({ ...query, from: { lat: 90.0004, lng: 0 } }).success).toBe(false);
    expect(nearMeInput.safeParse({ ...query, from: { lat: 0, lng: -180.2 } }).success).toBe(false);
  });
});
