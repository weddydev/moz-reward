import { describe, expect, it } from "vitest";
import { parseTab, REQUEST_TABS } from "./tabs";

describe("[P2-02] Requests tabs", () => {
  it("[P2-02] reads each known tab from the URL", () => {
    for (const t of REQUEST_TABS) expect(parseTab(t)).toBe(t);
    expect(parseTab(["expired", "pending"])).toBe("expired");
  });

  it("[P2-02] falls back to Pending for a missing or unknown tab", () => {
    expect(parseTab(undefined)).toBe("pending");
    expect(parseTab("")).toBe("pending");
    expect(parseTab("rejected")).toBe("pending");
    expect(parseTab("__proto__")).toBe("pending");
  });
});
