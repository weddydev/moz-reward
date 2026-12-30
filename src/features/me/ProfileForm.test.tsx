// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AGE_MESSAGES } from "@/lib/age";
import { ProfileForm } from "./ProfileForm";

const save = vi.hoisted(() => vi.fn());
vi.mock("./actions", () => ({ updateMyProfileAction: save }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/me/profile",
}));

it("[IC-4] a number from outside the UK without 18+: the refusal has the way to the age check beside it", async () => {
  save.mockResolvedValue({
    ok: false,
    error: {
      code: "VALIDATION",
      message: "",
      fieldErrors: { phone: [AGE_MESSAGES.numberNeedsAdult] },
    },
  });
  render(
    <ProfileForm
      initial={{ fullName: "Asha Patel", phone: "+966 50 123 4567", day: "", month: "" }}
    />,
  );
  expect(screen.queryByTestId("profile-age-link")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByTestId("profile-save"));
    await Promise.resolve();
  });
  expect(screen.getByText(AGE_MESSAGES.numberNeedsAdult)).toBeInTheDocument();
  expect(screen.getByTestId("profile-age-link")).toHaveAttribute("href", "/me");
});
