// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Avatar } from "./Avatar";
import { Card } from "./Card";
import { cardClasses } from "./card-classes";
import { InitialsAvatar } from "./InitialsAvatar";

/** P4-10 criterion 6: the Market draws these without the client code; the markup must not change. */
describe("[P4-10] light parts draw what the full components draw", () => {
  it.each([
    [{ name: "Aisha Khan", size: 56 as const }],
    [{ name: "aisha", size: 40 as const, labelled: true }],
    [{ name: "", size: 32 as const }],
    [{ size: 40 as const, className: "ring-2" }],
  ])("InitialsAvatar %j is Avatar without a photo", (props) => {
    const light = render(<InitialsAvatar {...props} />).container.innerHTML;
    const full = render(<Avatar {...props} />).container.innerHTML;
    expect(light).toBe(full);
  });

  it.each([
    ["placed", undefined],
    ["placed", "flex flex-col gap-3 p-4"],
    ["dark", "p-5"],
  ] as const)("cardClasses(%s, %j) is a %s Card's class", (variant, className) => {
    const { container } = render(<Card variant={variant} className={className} />);
    expect(container.firstElementChild?.className).toBe(cardClasses(variant, className));
  });
});
