// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findLegalPage } from "@/content/legal";
import { LegalPageView } from "@/features/legal/LegalPageView";
import { CONSENT_COOKIE, COOKIE_SETTINGS_EVENT, consentCookie } from "@/lib/consent";
import { CookieNotice } from "./CookieNotice";
import { CookieSettingsButton } from "./CookieSettingsButton";

const clearCookie = (): void => {
  document.cookie = `${CONSENT_COOKIE}=; Path=/; Max-Age=0`;
};

afterEach(() => {
  cleanup();
  clearCookie();
  vi.restoreAllMocks();
});

const showNotice = (): void => {
  render(<CookieNotice path="/u" websiteId="site" initialChoice={null} />);
};
const region = () => screen.queryByRole("region", { name: "Cookies" });

const page = (slug: string) => {
  const found = findLegalPage(slug);
  if (!found) throw new Error(`${slug} missing`);
  return found;
};

describe("[P5-05] cookie notice and Cookie settings", () => {
  it("the final copy names strictly necessary cookies, Umami and device signals, and links to the Cookie Notice", () => {
    showNotice();
    const notice = region();
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("strictly necessary cookies");
    expect(notice?.textContent).toContain("Umami");
    expect(notice?.textContent).toContain("device signals only to prevent fraud");
    expect(
      within(notice as HTMLElement)
        .getByRole("link", { name: "Cookie Notice" })
        .getAttribute("href"),
    ).toBe("/legal/cookie-notice");
  });

  it("an answer given to the earlier wording (v1) asks again", () => {
    document.cookie = `${CONSENT_COOKIE}=analytics-v1-granted; Path=/`;
    showNotice();
    expect(region()).not.toBeNull();
  });

  it("Cookie settings reopens a decided notice, focused, with the current choice", () => {
    document.cookie = consentCookie("denied", false);
    render(<CookieNotice path="/u" websiteId="site" initialChoice="denied" />);
    expect(region()).toBeNull();
    act(() => {
      window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT));
    });
    const notice = region();
    expect(notice).not.toBeNull();
    expect(document.activeElement).toBe(notice);
    expect(notice?.textContent).toContain("Analytics is off.");
    fireEvent.click(screen.getByRole("button", { name: "Allow analytics" }));
    expect(region()).toBeNull();
    expect(document.cookie).toContain(`${CONSENT_COOKIE}=analytics-v2-granted`);
  });

  it("both Cookie settings controls fire the event that reopens the notice", () => {
    const fired = vi.fn();
    window.addEventListener(COOKIE_SETTINGS_EVENT, fired);
    render(
      <>
        <CookieSettingsButton appearance="button" />
        <CookieSettingsButton appearance="link" />
      </>,
    );
    fireEvent.click(screen.getByTestId("cookie-settings"));
    fireEvent.click(screen.getByTestId("cookie-settings-link"));
    expect(fired).toHaveBeenCalledTimes(2);
    window.removeEventListener(COOKIE_SETTINGS_EVENT, fired);
  });

  it("policy pages: the button ends the Cookie Notice, the site nav carries the link, the Market's doesn't", () => {
    render(<LegalPageView page={page("cookie-notice")} cookieSettings />);
    expect(screen.getByTestId("cookie-settings")).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Policies" });
    expect(within(nav).getByRole("button", { name: "Cookie settings" })).toBeTruthy();
    cleanup();

    render(<LegalPageView page={page("privacy-policy")} cookieSettings />);
    expect(screen.queryByTestId("cookie-settings")).toBeNull();
    expect(screen.getByTestId("cookie-settings-link")).toBeTruthy();
    cleanup();

    render(<LegalPageView page={page("marketplace-rules")} cookieSettings />);
    expect(screen.queryByTestId("cookie-settings-link")).toBeNull();
    cleanup();

    // No analytics set up: no choice to change, so no Cookie settings.
    render(<LegalPageView page={page("cookie-notice")} cookieSettings={false} />);
    expect(screen.queryByTestId("cookie-settings")).toBeNull();
    expect(screen.queryByTestId("cookie-settings-link")).toBeNull();
  });
});
