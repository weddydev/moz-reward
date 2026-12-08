// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("./actions", () => ({ approveRequestAction: vi.fn(), ownerApproveAction: vi.fn() }));

const { STALE_CODES } = await import("./ApproveForm");

describe("[P2-16] C-209: the approve form's stale codes", () => {
  it("[P2-16] C-209: a busy answer (UNAVAILABLE) keeps the form (toast), it doesn't refresh the queue", () => {
    expect(STALE_CODES.has("UNAVAILABLE")).toBe(false);
    expect(STALE_CODES.has("INTERNAL")).toBe(false);
    expect([...STALE_CODES].sort()).toEqual(["CONFLICT", "FORBIDDEN", "NOT_FOUND"]);
  });
});
