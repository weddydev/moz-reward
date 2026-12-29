// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined, prefetch: () => undefined }),
  usePathname: () => "/offers",
}));

const { CountryLinks } = await import("./CountryLinks");
const { offersHref } = await import("./href");

beforeEach(() => {
  document.cookie = "moz-country=; Path=/; Max-Age=0";
});

describe("[IC-2] the country row", () => {
  it("[IC-2] links keep the search and category, mark the current one, and write the cookie only on a tap", () => {
    render(
      <CountryLinks
        countries={["GB", "SA"]}
        query={{ search: "tea", category: "cafes", country: "GB" }}
      />,
    );
    const saudi = screen.getByRole("link", { name: "Saudi Arabia" });
    expect(saudi).toHaveAttribute("href", "/offers?q=tea&c=cafes&country=SA");
    expect(saudi).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "United Kingdom" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(document.cookie).toBe("");
    saudi.addEventListener("click", (e) => {
      e.preventDefault();
    });
    fireEvent.click(saudi);
    expect(document.cookie).toBe("moz-country=SA");
  });

  it("[IC-2] with only the UK on, no address names a country", () => {
    expect(offersHref({ search: "tea", category: null, country: null })).toBe("/offers?q=tea");
    expect(offersHref({ search: null, category: null, country: null })).toBe("/offers");
  });
});
