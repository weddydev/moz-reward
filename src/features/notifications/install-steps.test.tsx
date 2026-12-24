// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IosSteps } from "@/features/install/IosSteps";
import { InstallSteps } from "./InstallSteps";
import { PushDeviceCard } from "./PushDeviceCard";
import { PushExplainer } from "./PushExplainer";

const push = vi.hoisted(() => ({ state: "needs-install" }));
vi.mock("./use-push", () => ({
  usePush: () => ({
    state: push.state,
    busy: false,
    message: null,
    turnOn: vi.fn(),
    turnOff: vi.fn(),
  }),
}));

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15";
const SAFARI = `${IOS} (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1`;
const CHROME = `${IOS} (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1`;
/** iPadOS says it is a Mac; a Mac has no touch. */
const IPAD =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";

const browser = (userAgent: string): void => {
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5 });
};
const steps = (testId: string): string[] =>
  Array.from(screen.getByTestId(testId).querySelectorAll("li"), (li) => li.textContent);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("[P5-11] in Safari: the install guide's own words, then where to turn notifications on", () => {
  browser(SAFARI);
  render(
    <>
      <IosSteps testId="guide" />
      <InstallSteps />
    </>,
  );
  const guide = steps("guide");
  expect(guide).toHaveLength(4);
  expect(steps("push-install-steps")).toEqual([
    ...guide.slice(0, 3),
    "Open Moz Rewards from your home screen and turn notifications on there.",
  ]);
  expect(guide[3]).toBe("Open Moz Rewards from your home screen.");
});

it("[P5-11] an iPhone browser that isn't Safari: open the page in Safari first, then the same steps", () => {
  browser(SAFARI);
  render(<InstallSteps />);
  const inSafari = steps("push-install-steps");
  cleanup();
  browser(CHROME);
  render(<InstallSteps />);
  expect(steps("push-install-steps")).toEqual(["Open this page in Safari.", ...inSafari]);
});

it("[P5-11] the words fit an iPad as well as an iPhone, on the Wallet's card and in the settings", () => {
  browser(IPAD);
  render(
    <>
      <PushExplainer hasPoints />
      <PushDeviceCard />
    </>,
  );
  expect(screen.getByRole("heading", { name: "Get notifications on this device" })).toBeVisible();
  const text = document.body.textContent;
  expect(text).not.toMatch(/your iPhone/);
  expect(text.match(/iPhone and iPad show notifications only for apps/g)).toHaveLength(2);
  expect(text).toContain("in a few taps");
  expect(text).not.toContain("Open this page in Safari");
});
