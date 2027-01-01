// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeClientDeps } from "@/lib/realtime/client";

const toast = vi.hoisted(() => vi.fn());
const stream = vi.hoisted(() => ({ deps: null as RealtimeClientDeps | null }));
vi.mock("@/components/ui/Toast", () => ({ toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("./actions", () => ({ requestPointsAction: vi.fn() }));
vi.mock("@/features/celebrations/CelebrationHost", () => ({
  CelebrationHost: () => null,
  requestCelebrationClaim: () => undefined,
}));
vi.mock("@/lib/realtime/client", () => ({
  createRealtimeClient: (deps: RealtimeClientDeps) => {
    stream.deps = deps;
    return { start: () => undefined, stop: () => undefined, state: () => "open" };
  },
}));

const { CustomerRealtime } = await import("@/features/realtime/CustomerRealtime");
const { RequestPoints } = await import("./RequestPoints");

const decided = (data: unknown): void => {
  act(() => {
    stream.deps?.onEvent("request_decided", data);
  });
};

beforeEach(() => {
  toast.mockClear();
  render(
    <>
      <CustomerRealtime />
      <RequestPoints shopId="shop-1" shopName="Brew & Bloom Café" open={null} userId="u1" />
    </>,
  );
});
afterEach(() => {
  cleanup();
});

/** PRODUCT §5: the customer sees a rejection in real time if the shop's page is open. */
describe("[P5-14] a rejected request is said on the shop's open page", () => {
  it("[P5-14] this shop's rejection shows one toast in the bell's words, with no reason", () => {
    decided({ requestId: "r1", shopId: "shop-1", outcome: "rejected" });
    expect(toast.mock.calls).toEqual([["Brew & Bloom Café couldn't approve your points request."]]);
  });

  it("[P5-14] another shop's rejection says nothing here", () => {
    decided({ requestId: "r1", shopId: "shop-2", outcome: "rejected" });
    expect(toast).not.toHaveBeenCalled();
  });

  it.each(["approved", "awaiting_owner", "expired", "cancelled"])(
    "[P5-14] %s says nothing (it isn't a rejection)",
    (outcome) => {
      decided({ requestId: "r1", shopId: "shop-1", outcome });
      expect(toast).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, null, "rejected", { outcome: "rejected" }])(
    "[P5-14] an event without usable data (%j) is ignored",
    (data) => {
      decided(data);
      expect(toast).not.toHaveBeenCalled();
    },
  );
});
