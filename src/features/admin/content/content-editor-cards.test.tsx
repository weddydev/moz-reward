// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHIP_NUDGE_MESSAGE,
  CONTENT_SETTING_DEFAULTS,
  CONTENT_SETTING_MESSAGES,
  MARKETPLACE_CATEGORIES_DEFAULT,
} from "@/lib/content-settings";
import { activeChips, FEEDBACK_CHIPS } from "@/lib/feedback";
import { BannerTextsCard } from "./BannerTextsCard";
import { CategoriesCard } from "./CategoriesCard";
import { GameSettingsCard } from "./GameSettingsCard";
import { PhraseListCard } from "./PhraseListCard";
import { ReviewChipsCard } from "./ReviewChipsCard";
import * as actions from "./settings-actions";

const toastMock = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock("@/components/ui/Toast", () => ({ toast: toastMock }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("./settings-actions", () => ({
  saveContentSettingAction: vi.fn(),
  saveGamePlatformSettingsAction: vi.fn(),
}));

/** P4-09 plan §5: each editor card's own behaviour (the E2E drives one chip end to end). */
const V1 = "2026-12-12T10:00:00.123456Z";
const V2 = "2026-12-12T10:05:00.654321Z";
const CONFLICT = {
  ok: false as const,
  error: { code: "CONFLICT" as const, message: CONTENT_SETTING_MESSAGES.conflict },
};
const save = vi.mocked(actions.saveContentSettingAction);
const saveGame = vi.mocked(actions.saveGamePlatformSettingsAction);

beforeEach(() => {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: true,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }) as unknown as MediaQueryList;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const card = (testId: string): HTMLElement => screen.getByTestId(testId);
const click = (el: HTMLElement): void => {
  fireEvent.click(el);
};
const hydratedField = async (el: () => HTMLElement): Promise<void> => {
  await waitFor(() => {
    expect(el()).toBeEnabled();
  });
};

describe("[P4-09] marketplace categories card", () => {
  const render10 = (use: Record<string, number> = {}, version: string | null = V1) =>
    render(
      <CategoriesCard categories={MARKETPLACE_CATEGORIES_DEFAULT} use={use} version={version} />,
    );

  it("[P4-09] a category live listings use can't be removed: the button is disabled and says how many", async () => {
    render10({ electronics: 12, books: 1 });
    const rows = within(card("content-categories")).getAllByTestId("content-categories-row");
    await hydratedField(() => within(rows[1]!).getByRole("button", { name: /^Remove/ }));
    const electronics = within(rows[0]!).getByRole("button", { name: "Remove Electronics" });
    expect(electronics).toBeDisabled();
    expect(within(rows[0]!).getByTestId("content-categories-in-use")).toHaveTextContent(
      "12 live listings",
    );
    expect(electronics).toHaveAccessibleDescription("12 live listings");
    expect(within(rows[6]!).getByTestId("content-categories-in-use")).toHaveTextContent(
      "1 live listing",
    );
    expect(
      within(rows[1]!).getByRole("button", { name: "Remove Mobiles and tablets" }),
    ).toBeEnabled();
  });

  it("[P4-09] an empty name is a field error and nothing is sent; a valid edit sends the slugs it keeps and mints", async () => {
    save.mockResolvedValue({
      ok: true,
      data: { key: "marketplace_categories", value: [], version: V2 },
    });
    render10();
    const scope = within(card("content-categories"));
    await hydratedField(() => scope.getByTestId("content-categories-add"));
    click(scope.getByTestId("content-categories-add"));
    click(scope.getByTestId("content-categories-save"));
    expect(await scope.findByText("Enter a name.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();

    const labels = scope.getAllByTestId("content-categories-label");
    fireEvent.change(labels[10]!, { target: { value: "Garden & Tools" } });
    fireEvent.change(labels[0]!, { target: { value: "Tech" } });
    click(scope.getByRole("button", { name: "Move Mobiles and tablets up" }));
    click(scope.getByTestId("content-categories-save"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Categories saved.", "success");
    });
    const sent = save.mock.calls[0]![0] as { value: { slug: string; label: string }[] };
    expect(save.mock.calls[0]![0]).toMatchObject({
      key: "marketplace_categories",
      baseUpdatedAt: V1,
    });
    expect(sent.value.slice(0, 2)).toEqual([
      { slug: "mobiles", label: "Mobiles and tablets" },
      { slug: "electronics", label: "Tech" },
    ]);
    expect(sent.value.at(-1)).toEqual({ slug: "garden_tools", label: "Garden & Tools" });
    expect(refresh).toHaveBeenCalled();
  });

  it("[P4-09] a change made elsewhere: 'Changed elsewhere' with a reload; a removed category in use: the server's words", async () => {
    save.mockResolvedValueOnce(CONFLICT).mockResolvedValueOnce({
      ok: false,
      error: {
        code: "CONFLICT",
        message: CONTENT_SETTING_MESSAGES.categoryInUse([{ label: "Other", n: 2 }]),
      },
    });
    render10();
    const scope = within(card("content-categories"));
    await hydratedField(() => scope.getByTestId("content-categories-save"));
    click(scope.getByRole("button", { name: "Remove Other" }));
    click(scope.getByTestId("content-categories-save"));
    const conflict = await scope.findByTestId("content-categories-conflict");
    expect(conflict).toHaveTextContent(
      "Changed elsewhere. Reload to see the latest, then try again.",
    );
    expect(conflict).toHaveAttribute("role", "alert");
    click(within(conflict).getByRole("button", { name: "Reload" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    click(scope.getByTestId("content-categories-save"));
    expect(await scope.findByTestId("content-categories-error")).toHaveTextContent(
      "A category live listings use can't be removed: Other (2 listings).",
    );
    expect(scope.queryByTestId("content-categories-conflict")).toBeNull();
    // The base sent both times is the version the card opened on.
    expect(
      save.mock.calls.map(([input]) => (input as { baseUpdatedAt: unknown }).baseUpdatedAt),
    ).toEqual([V1, V1]);
  });

  it("[P4-09] P4-C close QA: a quick second Save after the first response sends nothing more", async () => {
    save.mockResolvedValue({
      ok: true,
      data: { key: "marketplace_categories", value: [], version: V2 },
    });
    render10();
    const scope = within(card("content-categories"));
    await hydratedField(() => scope.getByTestId("content-categories-save"));
    click(scope.getByRole("button", { name: "Remove Other" }));
    click(scope.getByTestId("content-categories-save"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Categories saved.", "success");
    });
    click(scope.getByTestId("content-categories-save"));
    await new Promise((r) => setTimeout(r, 20));
    expect(save).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledTimes(1);
  });

  it("[P4-09] no row stored yet: the base sent is null", async () => {
    save.mockResolvedValue(CONFLICT);
    render10({}, null);
    const scope = within(card("content-categories"));
    await hydratedField(() => scope.getByTestId("content-categories-save"));
    click(scope.getByRole("button", { name: "Remove Other" }));
    click(scope.getByTestId("content-categories-save"));
    await scope.findByTestId("content-categories-conflict");
    expect((save.mock.calls[0]![0] as { baseUpdatedAt: unknown }).baseUpdatedAt).toBeNull();
  });
});

describe("[P4-09] prohibited keywords card", () => {
  const renderList = (phrases: readonly string[]) =>
    render(
      <PhraseListCard
        settingKey="prohibited_keywords"
        title="Prohibited keywords"
        description="Held for review."
        fieldLabel="Prohibited keywords"
        phrases={phrases}
        max={2000}
        maxLength={60}
        version={V1}
        testId="content-keywords"
      />,
    );
  const letters = (i: number): string =>
    i < 26 ? String.fromCharCode(97 + i) : letters(Math.floor(i / 26) - 1) + letters(i % 26);

  it("[P4-09] the count against the cap reads '1,000 of 2,000' and follows typing; the new-listings note shows", async () => {
    renderList(Array.from({ length: 1000 }, (_, i) => `w${letters(i)}`));
    const scope = within(card("content-keywords"));
    expect(scope.getByTestId("content-keywords-count")).toHaveTextContent("1,000 of 2,000");
    expect(scope.getByTestId("content-keywords-note")).toHaveTextContent(
      "Applies to new and edited listings only.",
    );
    const field = scope.getByTestId("content-keywords-text");
    await hydratedField(() => field);
    fireEvent.change(field, { target: { value: "vape\n\nknife\n" } });
    expect(scope.getByTestId("content-keywords-count")).toHaveTextContent("2 of 2,000");
  });

  it("[P4-09] normalised duplicates are field errors naming both lines; nothing is sent", async () => {
    renderList(["vape"]);
    const scope = within(card("content-keywords"));
    const field = scope.getByTestId("content-keywords-text");
    await hydratedField(() => field);
    fireEvent.change(field, { target: { value: "Vape\nknife\nv4pe" } });
    click(scope.getByTestId("content-keywords-save"));
    expect(
      await scope.findByText(/Line 3: "v4pe" is the same as line 1 \("Vape"\) once normalised\./),
    ).toBeVisible();
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(save).not.toHaveBeenCalled();
  });

  it("[P4-09] an empty list saves (no keyword holds); a conflict says 'Changed elsewhere'", async () => {
    save.mockResolvedValueOnce(CONFLICT);
    renderList(["vape"]);
    const scope = within(card("content-keywords"));
    const field = scope.getByTestId("content-keywords-text");
    await hydratedField(() => field);
    fireEvent.change(field, { target: { value: "" } });
    click(scope.getByTestId("content-keywords-save"));
    expect(await scope.findByTestId("content-keywords-conflict")).toBeVisible();
    expect(save).toHaveBeenCalledWith({
      key: "prohibited_keywords",
      value: [],
      baseUpdatedAt: V1,
    });
  });
});

describe("[P4-09] review chips card", () => {
  const chips = activeChips(FEEDBACK_CHIPS);

  it("[P4-09] says the chips are the same for every rating and that removed chips stay on past feedback", () => {
    render(<ReviewChipsCard chips={chips} version={V1} />);
    expect(screen.getByTestId("content-chips-same")).toHaveTextContent(
      "Same chips for every rating.",
    );
    expect(screen.getByTestId("content-chips-note")).toHaveTextContent(
      "Removed chips stay on past feedback.",
    );
  });

  it("[P4-09] a nudging or repeated label is a field error; nothing is sent", async () => {
    render(<ReviewChipsCard chips={chips} version={V1} />);
    const scope = within(card("content-chips"));
    await hydratedField(() => scope.getByTestId("content-chips-add"));
    click(scope.getByTestId("content-chips-add"));
    const labels = scope.getAllByTestId("content-chips-label");
    fireEvent.change(labels[9]!, { target: { value: "5 stars" } });
    fireEvent.change(labels[1]!, { target: { value: "friendly STAFF" } });
    click(scope.getByTestId("content-chips-save"));
    expect(await scope.findByText(CHIP_NUDGE_MESSAGE)).toBeVisible();
    expect(scope.getByText("Another chip already says this.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });

  it("[P4-09] sends the active list in its new order: kept chips with their id, a new one without", async () => {
    save.mockResolvedValue({ ok: true, data: { key: "review_chips", value: [], version: V2 } });
    render(<ReviewChipsCard chips={chips} version={V1} />);
    const scope = within(card("content-chips"));
    await hydratedField(() => scope.getByTestId("content-chips-add"));
    click(scope.getByRole("button", { name: "Remove Too noisy" }));
    click(scope.getByRole("button", { name: "Move Great coffee up" }));
    click(scope.getByTestId("content-chips-add"));
    fireEvent.change(scope.getAllByTestId("content-chips-label").at(-1)!, {
      target: { value: " Lovely music " },
    });
    click(scope.getByTestId("content-chips-save"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Review chips saved.", "success");
    });
    const sent = save.mock.calls[0]![0] as { value: { id?: string; label: string }[] };
    expect(sent.value[0]).toEqual({ id: "great-coffee", label: "Great coffee" });
    expect(sent.value.map((c) => c.id)).not.toContain("too-noisy");
    expect(sent.value.at(-1)).toEqual({ label: "Lovely music" });
  });

  it("[P4-09] P4-C close: keyboard focus survives remove and move: next row's field, the other arrow at an end, a polite line", async () => {
    render(<ReviewChipsCard chips={chips} version={V1} />);
    const scope = within(card("content-chips"));
    await hydratedField(() => scope.getByTestId("content-chips-add"));
    const live = scope.getByTestId("content-chips-live");
    expect(live).toHaveAttribute("aria-live", "polite");
    expect(live).toHaveTextContent("");

    // Remove a middle row: focus moves to the field of the row that took its place.
    const removeCoffee = scope.getByRole("button", { name: "Remove Great coffee" });
    removeCoffee.focus();
    click(removeCoffee);
    const labels = scope.getAllByTestId<HTMLInputElement>("content-chips-label");
    expect(document.activeElement).toBe(labels[1]);
    expect(labels[1]!.value).toBe(chips[2]!.label);
    expect(live).toHaveTextContent("Removed Great coffee");

    // Move the second row up to the top: its up arrow is now disabled, so focus goes to its down arrow.
    const name = labels[1]!.value;
    const up = scope.getByRole("button", { name: `Move ${name} up` });
    up.focus();
    click(up);
    expect(document.activeElement).toBe(scope.getByRole("button", { name: `Move ${name} down` }));
    expect(live).toHaveTextContent(`Moved ${name} to position 1`);

    // Move it down once (not to the end): focus stays on its down arrow, which React may have moved in the DOM.
    click(scope.getByRole("button", { name: `Move ${name} down` }));
    expect(document.activeElement).toBe(scope.getByRole("button", { name: `Move ${name} down` }));
    expect(live).toHaveTextContent(`Moved ${name} to position 2`);

    // Remove the last row: no next row, so focus goes to "Add a chip".
    const rows = scope.getAllByTestId<HTMLInputElement>("content-chips-label");
    const lastName = rows.at(-1)!.value;
    click(scope.getByRole("button", { name: `Remove ${lastName}` }));
    expect(document.activeElement).toBe(scope.getByTestId("content-chips-add"));
    expect(live).toHaveTextContent(`Removed ${lastName}`);
  });

  it("[P4-09] P4-C close: moving the last-but-one row to the end puts focus on its up arrow", async () => {
    render(<ReviewChipsCard chips={chips} version={V1} />);
    const scope = within(card("content-chips"));
    await hydratedField(() => scope.getByTestId("content-chips-add"));
    const labels = scope.getAllByTestId<HTMLInputElement>("content-chips-label");
    const name = labels.at(-2)!.value;
    click(scope.getByRole("button", { name: `Move ${name} down` }));
    expect(document.activeElement).toBe(scope.getByRole("button", { name: `Move ${name} up` }));
    expect(scope.getByTestId("content-chips-live")).toHaveTextContent(
      `Moved ${name} to position ${String(labels.length)}`,
    );
  });

  it("[P4-09] a conflict says 'Changed elsewhere' and keeps the edits", async () => {
    save.mockResolvedValue(CONFLICT);
    render(<ReviewChipsCard chips={chips} version={V1} />);
    const scope = within(card("content-chips"));
    await hydratedField(() => scope.getByTestId("content-chips-add"));
    click(scope.getByRole("button", { name: "Remove Clean" }));
    click(scope.getByTestId("content-chips-save"));
    expect(await scope.findByTestId("content-chips-conflict")).toHaveTextContent(
      CONTENT_SETTING_MESSAGES.conflict,
    );
    expect(scope.getAllByTestId("content-chips-row")).toHaveLength(8);
  });

  it("[P4-09] P4-C close QA: a second Save or Enter before the page's refresh lands sends nothing more (one POST, one toast)", async () => {
    save.mockResolvedValue({ ok: true, data: { key: "review_chips", value: [], version: V2 } });
    const view = render(<ReviewChipsCard chips={chips} version={V1} />);
    const scope = within(card("content-chips"));
    await hydratedField(() => scope.getByTestId("content-chips-add"));
    click(scope.getByTestId("content-chips-add"));
    fireEvent.change(scope.getAllByTestId("content-chips-label").at(-1)!, {
      target: { value: "Lovely music" },
    });
    // Two submits in the same tick (a double Enter): the second is dropped.
    const form = document.getElementById("content-chips-form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Review chips saved.", "success");
    });
    // After the response, before `router.refresh` re-keys the card: Save and Enter again (the QA's ~150 ms case).
    click(scope.getByTestId("content-chips-save"));
    fireEvent.submit(form);
    await new Promise((r) => setTimeout(r, 20));
    expect(save).toHaveBeenCalledTimes(1);
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(scope.getByTestId("content-chips-save")).toHaveAttribute("aria-busy", "true");

    // The refresh lands with the new version (same card, no re-key here): the card can save again.
    view.rerender(<ReviewChipsCard chips={chips} version={V2} />);
    fireEvent.change(scope.getAllByTestId("content-chips-label").at(-1)!, {
      target: { value: "Lovely tunes" },
    });
    click(scope.getByTestId("content-chips-save"));
    await waitFor(() => {
      expect(save).toHaveBeenCalledTimes(2);
    });
    expect((save.mock.calls[1]![0] as { baseUpdatedAt: unknown }).baseUpdatedAt).toBe(V2);
  });
});

describe("[P4-09] banner template texts card", () => {
  it("[P4-09] a row per template with its thumbnail; a character the banner can't draw is a field error", async () => {
    render(<BannerTextsCard texts={CONTENT_SETTING_DEFAULTS.banner_template_texts} version={V1} />);
    const scope = within(card("content-banner-texts"));
    expect(scope.getAllByTestId("content-banner-texts-row")).toHaveLength(6);
    expect(scope.getAllByTestId("content-banner-texts-thumb")[0]).toHaveAttribute(
      "src",
      expect.stringMatching(/^data:image\/svg\+xml/),
    );
    const headline = scope.getAllByTestId("content-banner-texts-headline")[1]!;
    await hydratedField(() => headline);
    fireEvent.change(headline, { target: { value: "Coffee ☕ time" } });
    fireEvent.change(scope.getAllByTestId("content-banner-texts-name")[0]!, {
      target: { value: "" },
    });
    click(scope.getByTestId("content-banner-texts-save"));
    expect(
      await scope.findByText("The banner can't show ☕: use letters, numbers and punctuation."),
    ).toBeVisible();
    expect(scope.getByText("Enter a name.")).toBeVisible();
    expect(save).not.toHaveBeenCalled();
  });

  it("[P4-09] a conflict says 'Changed elsewhere'", async () => {
    save.mockResolvedValue(CONFLICT);
    render(<BannerTextsCard texts={CONTENT_SETTING_DEFAULTS.banner_template_texts} version={V1} />);
    const scope = within(card("content-banner-texts"));
    const name = scope.getAllByTestId("content-banner-texts-name")[2]!;
    await hydratedField(() => name);
    fireEvent.change(name, { target: { value: "Bars of gold" } });
    click(scope.getByTestId("content-banner-texts-save"));
    expect(await scope.findByTestId("content-banner-texts-conflict")).toBeVisible();
    expect(save.mock.calls[0]![0]).toMatchObject({
      key: "banner_template_texts",
      baseUpdatedAt: V1,
    });
  });
});

describe("[P4-09] Stack the Gold card", () => {
  const SETTINGS = {
    eligiblePlaysPerDay: 10,
    bonusMaxGold: 50,
    thresholdMin: 5,
    thresholdMax: 200,
  };

  it("[P4-09] a moderator sees the four numbers read-only, with nothing to change", () => {
    render(<GameSettingsCard settings={SETTINGS} version={V1} editable={false} />);
    const scope = within(card("content-game"));
    expect(scope.getByTestId("content-game-eligiblePlaysPerDay")).toHaveTextContent(
      "10 plays a day",
    );
    expect(scope.getByTestId("content-game-thresholdMax")).toHaveTextContent("200 points");
    expect(scope.getByTestId("content-game-read-only")).toHaveTextContent(
      "Only an admin owner can change these.",
    );
    expect(scope.queryByRole("textbox")).toBeNull();
    expect(scope.queryByTestId("content-game-save")).toBeNull();
  });

  it("[P4-09] the owner: bounds and the threshold order checked in the form; a valid change is sent with the version", async () => {
    saveGame.mockResolvedValue({ ok: true, data: { ...SETTINGS, bonusMaxGold: 40, version: V2 } });
    render(<GameSettingsCard settings={SETTINGS} version={V1} editable />);
    const scope = within(card("content-game"));
    const field = (k: string): HTMLElement => scope.getByTestId(`content-game-${k}`);
    await hydratedField(() => field("bonusMaxGold"));
    fireEvent.change(field("eligiblePlaysPerDay"), { target: { value: "11" } });
    fireEvent.change(field("thresholdMin"), { target: { value: "300" } });
    click(scope.getByTestId("content-game-save"));
    expect(await scope.findByText("Enter a whole number from 1 to 10.")).toBeVisible();
    expect(scope.getByText("The highest threshold can't be below the lowest.")).toBeVisible();
    expect(saveGame).not.toHaveBeenCalled();
    fireEvent.change(field("eligiblePlaysPerDay"), { target: { value: "10" } });
    fireEvent.change(field("thresholdMin"), { target: { value: "5" } });
    fireEvent.change(field("bonusMaxGold"), { target: { value: "40" } });
    click(scope.getByTestId("content-game-save"));
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalledWith("Stack the Gold settings saved.", "success");
    });
    expect(saveGame).toHaveBeenCalledWith({
      settings: { ...SETTINGS, bonusMaxGold: 40 },
      baseUpdatedAt: V1,
    });
  });

  it("[P4-09] a conflict says 'Changed elsewhere'", async () => {
    saveGame.mockResolvedValue(CONFLICT);
    render(<GameSettingsCard settings={SETTINGS} version={V1} editable />);
    const scope = within(card("content-game"));
    const bonus = scope.getByTestId("content-game-bonusMaxGold");
    await hydratedField(() => bonus);
    fireEvent.change(bonus, { target: { value: "45" } });
    click(scope.getByTestId("content-game-save"));
    expect(await scope.findByTestId("content-game-conflict")).toHaveTextContent(
      CONTENT_SETTING_MESSAGES.conflict,
    );
  });
});
