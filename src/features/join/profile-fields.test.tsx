// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_PROFILE, ProfileFields } from "./ProfileFields";

const fields = <ProfileFields value={EMPTY_PROFILE} onChange={vi.fn()} errors={{}} />;
afterEach(cleanup);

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

describe("[P5-14] W6: ProfileFields: the phone keyboard and the empty birthday", () => {
  it("the name starts each word with a capital, and the keyboard's key says Next", () => {
    render(fields);
    expect(screen.getByLabelText("Full name")).toHaveAttribute("autocapitalize", "words");
    expect(screen.getByLabelText("Full name")).toHaveAttribute("enterkeyhint", "next");
    expect(screen.getByLabelText("UK mobile number")).toHaveAttribute("enterkeyhint", "next");
  });

  it("an empty Day or Month doesn't repeat its label", () => {
    render(fields);
    for (const label of ["Day", "Month"])
      expect(screen.getByLabelText(label)).toHaveDisplayValue("–");
  });

  it("Enter goes to the next field, as the key says, and doesn't send the form", () => {
    render(fields);
    const name = screen.getByLabelText("Full name");
    const mobile = screen.getByLabelText("UK mobile number");
    name.focus();
    // `false`: the browser's own answer to Enter (sending the form) was prevented.
    expect(fireEvent.keyDown(name, { key: "Enter" })).toBe(false);
    expect(mobile).toHaveFocus();
    expect(fireEvent.keyDown(mobile, { key: "Enter" })).toBe(false);
    expect(screen.getByLabelText("Day")).toHaveFocus();
  });

  it("other keys, and the Enter that picks a word in an input method, are left alone", () => {
    render(fields);
    const name = screen.getByLabelText("Full name");
    name.focus();
    expect(fireEvent.keyDown(name, { key: "a" })).toBe(true);
    const picking = createEvent.keyDown(name, { key: "Enter", isComposing: true });
    expect(fireEvent(name, picking)).toBe(true);
    expect(name).toHaveFocus();
  });
});
