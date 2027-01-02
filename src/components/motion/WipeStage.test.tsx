// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WipeStage } from "./WipeStage";

const nav = vi.hoisted(() => ({ pathname: "/me" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));
const registerWipeStage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/motion/wipe-stage", () => ({ registerWipeStage }));

const settle = (): Promise<void> =>
  act(async () => {
    await import("@/lib/motion/wipe-stage");
    await Promise.resolve();
  });

describe("[P5-14] the gold wipe's code loads on the pages that play it", () => {
  beforeEach(() => {
    registerWipeStage.mockClear();
  });
  afterEach(cleanup);

  it("not on another page; once on the Wallet; kept on the pages after it; gone with the shell", async () => {
    nav.pathname = "/me";
    const { container, rerender, unmount } = render(<WipeStage />);
    await settle();
    expect(registerWipeStage).not.toHaveBeenCalled();
    for (const p of ["/wallet", "/shops/3f2a", "/offers", "/wallet"]) {
      nav.pathname = p;
      rerender(<WipeStage />);
      await settle();
    }
    expect(registerWipeStage.mock.calls).toEqual([[container.firstElementChild]]);
    unmount();
    expect(registerWipeStage.mock.calls.slice(1)).toEqual([[null]]);
  });

  it("a shop page opened first loads it too (its way back plays the wipe)", async () => {
    nav.pathname = "/shops/3f2a";
    render(<WipeStage />);
    await settle();
    expect(registerWipeStage).toHaveBeenCalledTimes(1);
  });

  it("a shell that left before the code arrived registers nothing", async () => {
    nav.pathname = "/wallet";
    render(<WipeStage />).unmount();
    await settle();
    expect(registerWipeStage).not.toHaveBeenCalled();
  });
});
