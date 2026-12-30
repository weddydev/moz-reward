// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { variantFileName } from "@/lib/uploads";
import { PhotosCard } from "./PhotosCard";

vi.mock("./actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(cleanup);

const SET = { set: "0123456789abcdef", formats: ["avif", "webp"], widths: [640, 1280] } as const;
const sized = `https://cdn.example/public/shops/s1/u1/${variantFileName(SET, 1280, "webp")}`;
const old = "https://cdn.example/public/shops/s1/u2/old.webp";
const card = (coverUrl: string) =>
  render(
    <PhotosCard
      shopId="s1"
      shopName="Bean"
      logoUrl={null}
      coverUrl={coverUrl}
      gallery={[{ id: "g1", url: sized }]}
    />,
  );

describe("[P5-08] Settings photo previews fetch the size shown", () => {
  it("cover and gallery offer the set's widths with the width they are shown at", () => {
    card(sized);
    const cover = screen.getByTestId("settings-cover").querySelector("img");
    expect(cover?.getAttribute("srcset")).toContain("640w");
    expect(cover?.getAttribute("sizes")).toContain("448px");
    const item = screen.getByTestId("settings-gallery-item").querySelector("img");
    expect(item?.getAttribute("srcset")).toContain("640w");
    expect(item?.getAttribute("sizes")).toContain("50vw");
  });

  it.each([old, "blob:https://app.example/1"])("%s, which names no set, shows as it is", (url) => {
    card(url);
    const cover = screen.getByTestId("settings-cover").querySelector("img");
    expect(cover?.getAttribute("src")).toBe(url);
    expect(cover?.hasAttribute("srcset")).toBe(false);
  });
});
