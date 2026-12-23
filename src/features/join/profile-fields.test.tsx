// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EMPTY_PROFILE, ProfileFields } from "./ProfileFields";

const fields = <ProfileFields value={EMPTY_PROFILE} onChange={vi.fn()} errors={{}} />;

describe("[P5-14] ProfileFields: nothing typed before the page is ready is lost (KI-20)", () => {
  it("every field of the server's page is locked", () => {
    const page = document.createElement("div");
    page.innerHTML = renderToString(fields);
    const controls = [...page.querySelectorAll<HTMLInputElement>("input, select")];
    expect(controls).toHaveLength(5);
    expect(controls.filter((c) => !c.disabled).map((c) => c.id)).toEqual([]);
  });

  it("they open once React owns the page", () => {
    render(fields);
    expect(screen.getByLabelText("Full name")).toBeEnabled();
    expect(screen.getByLabelText("UK mobile number")).toBeEnabled();
  });
});
