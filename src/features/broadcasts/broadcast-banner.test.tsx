// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BROADCAST_FROM, BroadcastBanner } from "./BroadcastBanner";

/** [P4-09] step H: the dashboard's broadcast banner (plan §5; MUST 7 text nodes only; `<script>` kept as text). */
afterEach(() => {
  cleanup();
});

describe("[P4-09] broadcast banner", () => {
  it("[P4-09] is a note with the title, the body's line breaks and who it is from", () => {
    render(
      <BroadcastBanner title="Planned maintenance" body={"Tonight from 10pm.\nApprovals work."} />,
    );
    const banner = screen.getByTestId("broadcast-banner");
    // P4-C close (design LOW): present at load, so a note, not a live status region.
    expect(banner).toHaveAttribute("role", "note");
    // P4-C close (design MEDIUM 1): the dashboard's placed card (DESIGN §6.1), not the retired flat surface.
    expect(banner.className).toContain("m-placed");
    expect(banner.className).toContain("m-card");
    expect(banner.className).not.toMatch(/\bborder-line\b|\bbg-surface\b/);
    expect(banner).toHaveTextContent(BROADCAST_FROM);
    expect(screen.getByTestId("broadcast-banner-title")).toHaveTextContent("Planned maintenance");
    const body = screen.getByTestId("broadcast-banner-body");
    expect(body.textContent).toBe("Tonight from 10pm.\nApprovals work.");
    expect(body.className).toContain("whitespace-pre-line");
    // No link anywhere: a broadcast can't carry one.
    expect(banner.querySelector("a")).toBeNull();
  });

  it("[P4-09] markup in the text stays text: each field is one text node, no element made", () => {
    const title = "<script>window.__xss=1</script>";
    const body = '<img src=x onerror="window.__xss=1"><b>bold</b>';
    render(<BroadcastBanner title={title} body={body} />);
    const banner = screen.getByTestId("broadcast-banner");
    expect(banner.querySelector("script, img, b")).toBeNull();
    for (const [id, text] of [
      ["broadcast-banner-title", title],
      ["broadcast-banner-body", body],
    ] as const) {
      const el = screen.getByTestId(id);
      expect(el.childNodes).toHaveLength(1);
      expect(el.firstChild?.nodeType).toBe(Node.TEXT_NODE);
      expect(el.textContent).toBe(text);
    }
  });
});
