// @vitest-environment jsdom
import { act } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_BADGE_LABEL } from "@/lib/demo-notice";
import { DemoNoticeLoader, keepServerNotice } from "./DemoNoticeLoader";

/** The notice's file is there, its fetch fails: what the loader's `import()` gets offline or after a deploy. */
vi.mock("./DemoNotice", () => ({
  get DemoNotice(): never {
    throw new TypeError("Failed to fetch dynamically imported module: x.js");
  },
}));
// The App Router's `next/dynamic`, as the build aliases it; on its own the name gives the Pages Router's, which hydrates
// in another way.
vi.mock("next/dynamic", async () => ({
  default: (await import("next/dist/shared/lib/app-dynamic")).default,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const SERVER_BAR = `<div class="demo-bar"><button type="button" data-demo-badge="">${DEMO_BADGE_LABEL}</button></div>`;

function Page({ children }: { children?: React.ReactNode }): React.JSX.Element {
  return (
    <>
      {children}
      <main>The page</main>
    </>
  );
}

describe("[P5-14] the demo notice's code can't be fetched: the page stays up", () => {
  let host: HTMLElement;
  let root: Root | undefined;
  const reportError = vi.fn();
  beforeEach(() => {
    host = document.body.appendChild(document.createElement("div"));
    reportError.mockClear();
    vi.stubGlobal("reportError", reportError);
  });
  afterEach(() => {
    act(() => root?.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  async function hydrate(bar: string): Promise<{ errors: unknown[]; main: Element | null }> {
    host.innerHTML = bar + renderToString(<Page />);
    const main = host.querySelector("main");
    const errors: unknown[] = [];
    const keep = (e: unknown): void => void errors.push(e);
    await act(async () => {
      root = hydrateRoot(
        host,
        <Page>
          <DemoNoticeLoader />
        </Page>,
        { onUncaughtError: keep, onCaughtError: keep, onRecoverableError: keep },
      );
      await new Promise((r) => setTimeout(r, 20));
    });
    return { errors, main };
  }

  it("[P5-14] the server's badge stays as it was, and the page hydrates in place", async () => {
    const { errors, main } = await hydrate(SERVER_BAR);
    expect(errors).toEqual([]);
    expect(host.querySelector("[data-demo-badge]")).toHaveTextContent(DEMO_BADGE_LABEL);
    expect(host.querySelectorAll(".demo-bar")).toHaveLength(1);
    expect(host.querySelector("main")).toBe(main);
    expect(reportError).not.toHaveBeenCalled();
  });

  it("[P5-14] a page the server gave no badge (the admin console) gets none; a real bug is reported", () => {
    const bug = new Error("the module threw");
    const Kept = keepServerNotice(bug);
    expect(reportError).toHaveBeenCalledExactlyOnceWith(bug);
    expect(renderToString(<Kept />)).toBe("");
  });
});
