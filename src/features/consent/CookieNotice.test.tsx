// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findLegalPage } from "@/content/legal";
import { LegalPageView } from "@/features/legal/LegalPageView";
import { CONSENT_COOKIE, COOKIE_SETTINGS_EVENT, consentCookie } from "@/lib/consent";
import { CookieNotice, cookieNoticePage } from "./CookieNotice";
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

describe("[P5-05] withdrawing analytics stops Umami in the same visit (P5-B close review)", () => {
  afterEach(() => {
    window.localStorage.removeItem("umami.disabled");
    document.querySelector("script[data-moz-analytics]")?.remove();
  });

  const reopenAndChoose = (name: "Allow analytics" | "No thanks"): void => {
    act(() => {
      window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT));
    });
    fireEvent.click(screen.getByRole("button", { name }));
  };

  it("'No thanks' sets Umami's off switch at once; allowing again clears it", () => {
    showNotice();
    fireEvent.click(screen.getByRole("button", { name: "Allow analytics" }));
    expect(document.querySelector("script[data-moz-analytics]")).not.toBeNull();
    expect(window.localStorage.getItem("umami.disabled")).toBeNull();

    reopenAndChoose("No thanks");
    expect(window.localStorage.getItem("umami.disabled")).toBe("1");

    reopenAndChoose("Allow analytics");
    expect(window.localStorage.getItem("umami.disabled")).toBeNull();
  });

  it("a stale switch from an earlier 'No thanks' is cleared when analytics is allowed", () => {
    window.localStorage.setItem("umami.disabled", "1");
    showNotice();
    fireEvent.click(screen.getByRole("button", { name: "Allow analytics" }));
    expect(window.localStorage.getItem("umami.disabled")).toBeNull();
  });

  it("storage refused while the tracker runs: the page reloads (the new page loads no script)", () => {
    const reload = vi.spyOn(cookieNoticePage, "reload").mockImplementation(() => undefined);
    showNotice();
    fireEvent.click(screen.getByRole("button", { name: "Allow analytics" }));
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    reopenAndChoose("No thanks");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("storage refused before any tracker loaded: no reload, the choice is still stored", () => {
    const reload = vi.spyOn(cookieNoticePage, "reload").mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    showNotice();
    fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    expect(reload).not.toHaveBeenCalled();
    expect(document.cookie).toContain(`${CONSENT_COOKIE}=analytics-v2-denied`);
  });
});

describe("[P5-05] focus after a choice in the reopened notice (P5-B close review)", () => {
  it("returns to the Cookie settings control that opened it, not <body>", () => {
    document.cookie = consentCookie("denied", false);
    render(
      <>
        <button type="button" data-testid="opener">
          Cookie settings
        </button>
        <CookieNotice path="/u" websiteId="site" initialChoice="denied" />
      </>,
    );
    const opener = screen.getByTestId("opener");
    opener.focus();
    act(() => {
      window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT));
    });
    expect(document.activeElement).toBe(region());
    fireEvent.click(screen.getByRole("button", { name: "No thanks" }));
    expect(region()).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});

describe("[P5-05] reopened notice and other tabs (P5-B close QA)", () => {
  it("Esc closes a notice reopened from Cookie settings, keeps the stored choice and returns focus", () => {
    document.cookie = consentCookie("granted", false);
    render(
      <>
        <button type="button" data-testid="opener">
          Cookie settings
        </button>
        <CookieNotice path="/u" websiteId="site" initialChoice="granted" />
      </>,
    );
    const opener = screen.getByTestId("opener");
    opener.focus();
    act(() => {
      window.dispatchEvent(new Event(COOKIE_SETTINGS_EVENT));
    });
    fireEvent.keyDown(region() as HTMLElement, { key: "Escape" });
    expect(region()).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.cookie).toContain(`${CONSENT_COOKIE}=analytics-v2-granted`);
  });

  it("Esc does nothing on a first-time notice (a choice is still needed)", () => {
    showNotice();
    fireEvent.keyDown(region() as HTMLElement, { key: "Escape" });
    expect(region()).not.toBeNull();
  });

  it("a choice made in another tab closes this tab's notice when it gets focus back", () => {
    showNotice();
    expect(region()).not.toBeNull();
    document.cookie = consentCookie("denied", false); // the other tab's write
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(region()).toBeNull();
  });
});
