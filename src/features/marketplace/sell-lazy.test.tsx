import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { renderToPipeableStream } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MARKETPLACE_CATEGORIES_DEFAULT } from "@/lib/content-settings";
import { emptyDraft } from "./sell-model";

vi.mock("./actions", () => ({ createListingAction: vi.fn(), editListingAction: vi.fn() }));
vi.mock("@/features/age/actions", () => ({ confirmAdultAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/market/sell",
}));

const { SellPage } = await import("./SellPage");

/** The HTML the server streams from the moment the shell is ready, as a browser without scripts would show it. */
async function served(adult: boolean): Promise<string> {
  const out = new PassThrough();
  const stream = renderToPipeableStream(
    <SellPage
      title="Sell an item"
      standing={{ adult, barred: false, activeCount: 0, activeMax: 3 }}
      categories={MARKETPLACE_CATEGORIES_DEFAULT}
      initial={emptyDraft()}
      now={Date.now()}
    />,
    { onShellReady: () => stream.pipe(out) },
  );
  return text(out);
}

/** The disabled fieldset every control of the page's form sits in until React owns it. */
const gate = /<fieldset(?=[^>]*disabled="")(?=[^>]*data-hydrating="")[^>]*>/;

describe("[P5-14] the sell page's form and 18+ question load on demand", () => {
  it("[P5-14] the server's HTML has the whole form, with no placeholder first", async () => {
    const html = await served(true);
    expect(html).not.toContain("<template");
    expect(html.slice(html.search(gate))).toContain('data-testid="sell-submit"');
    expect(html).toContain('data-testid="sell-preview"');
  });

  it("[P5-14] the 18+ question too, disabled until it hydrates so no answer is lost (KI-137)", async () => {
    const html = await served(false);
    expect(html).not.toContain("<template");
    expect(html.search(gate)).toBeGreaterThan(-1);
    expect(html.slice(html.search(gate))).toContain('data-testid="age-submit"');
  });
});
