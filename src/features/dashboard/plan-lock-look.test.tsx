// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { Bell } from "lucide-react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Checkbox } from "@/components/ui/Checkbox";
import { Chip } from "@/components/ui/Chip";
import { IconButton } from "@/components/ui/IconButton";
import { Switch } from "@/components/ui/Switch";
import { InvoiceSettingsCard } from "@/features/admin/plans/InvoiceSettingsCard";
import { SettingsCard } from "@/features/settings/SettingsCard";
import { PlanLock } from "./PlanLock";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
vi.mock("@/features/admin/plans/actions", () => ({ saveInvoiceSettingsAction: vi.fn() }));

// The real stylesheet: jsdom cascades it, so these are the computed looks a browser gives.
beforeAll(() => {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/styles/molten.css", "utf8");
  document.head.append(style);
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const look = (el: Element): string => {
  const s = getComputedStyle(el);
  return `${s.opacity} ${s.cursor}`;
};

describe("[P2-10] a plan-locked area looks locked; a hydrating form doesn't dim (DR-M1, DR-M2)", () => {
  it("[P2-10] inside PlanLock the icon button, the chip and the seal checkbox look disabled", () => {
    render(
      <PlanLock reason="Your plan has ended. Renew to make changes.">
        <IconButton icon={Bell} label="Remind me" />
        <Chip selected={false} onToggle={() => undefined}>
          Coffee
        </Chip>
        <Checkbox label="Show on the map" />
      </PlanLock>,
    );
    expect(look(screen.getByRole("button", { name: "Remind me" }))).toBe("0.55 not-allowed");
    expect(look(screen.getByRole("button", { name: "Coffee" }))).toBe("0.55 not-allowed");
    const row = screen.getByLabelText("Show on the map").closest(".m-chk");
    expect(row).not.toBeNull();
    expect(look(row as Element)).toBe("0.55 not-allowed");
  });

  it("[P2-10] a form locked for good (`data-locked`, the join sheet after a refusal) dims its checkbox too", () => {
    render(
      <fieldset disabled data-locked="">
        <Checkbox label="Show on the map" />
      </fieldset>,
    );
    const row = screen.getByLabelText("Show on the map").closest(".m-chk");
    expect(look(row as Element)).toBe("0.55 not-allowed");
  });

  it("[P2-10] without a plan lock the same controls keep full strength", () => {
    render(
      <>
        <IconButton icon={Bell} label="Remind me" />
        <Checkbox label="Show on the map" />
      </>,
    );
    expect(getComputedStyle(screen.getByRole("button", { name: "Remind me" })).opacity).not.toBe(
      "0.55",
    );
    const row = screen.getByLabelText("Show on the map").closest(".m-chk");
    expect(getComputedStyle(row as Element).opacity).not.toBe("0.55");
  });

  it("[P2-09] the server HTML of an admin form (hydration lock) keeps its fields and button at full strength, cursor progress", () => {
    document.body.innerHTML = renderToString(<InvoiceSettingsCard settings={null} canEdit />);
    const name = document.querySelector('[data-testid="invoice-supplier-name"]');
    const save = document.querySelector('[data-testid="invoice-details-save"]');
    expect(name).toBeDisabled();
    expect(look(name as Element)).toBe("1 progress");
    expect(save).toBeDisabled();
    expect(look(save as Element)).toBe("1 progress");
  });

  it("[P5-14] a switch dims under a plan lock, not in a Settings card waiting for hydration", () => {
    const row = <Switch label="Sounds" checked onCheckedChange={() => undefined} />;
    const opacity = () => getComputedStyle(document.querySelector(".m-trow") as Element).opacity;
    render(<PlanLock reason="Your plan has ended.">{row}</PlanLock>);
    expect(opacity()).toBe("0.55");
    cleanup();
    document.body.innerHTML = renderToString(
      <SettingsCard title="This device" testId="card">
        {row}
      </SettingsCard>,
    );
    expect(document.querySelector("fieldset")?.disabled).toBe(true);
    expect(opacity()).not.toBe("0.55");
  });

  it("[P2-09] a field or button disabled for real (not hydrating) still dims", () => {
    document.body.innerHTML =
      '<div class="m-field"><input id="f" disabled></div><button class="m-btn" id="b" disabled>Save</button>';
    expect(look(document.getElementById("f") as Element)).toBe("0.55 not-allowed");
    expect(look(document.getElementById("b") as Element)).toBe("0.55 not-allowed");
  });
});
