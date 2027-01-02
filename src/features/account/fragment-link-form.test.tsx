// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FragmentLinkForm } from "./FragmentLinkForm";

const ID = "0b6f3c1e-8f5a-4d2b-9c7e-1a2b3c4d5e6f";
const link = (letter: string): string => `#${ID}.${letter.repeat(43)}`;
const PATH = "/my-data/download";

function open(hash: string, part = "main"): void {
  window.history.replaceState(null, "", `${PATH}${hash}`);
  render(
    <main id={part}>
      <FragmentLinkForm
        action="/api/data-export"
        idField="requestId"
        submitLabel="Download"
        pendingLabel="Downloading"
        missing={<p>This link does not work</p>}
      />
    </main>,
  );
}
/** The browser's own steps for a fragment opened on the page; `now`: the address by the time the event arrives. */
function follow(hash: string, now = hash): void {
  act(() => {
    window.history.replaceState(null, "", `${PATH}${now}`);
    window.dispatchEvent(
      new HashChangeEvent("hashchange", { newURL: `${window.location.origin}${PATH}${hash}` }),
    );
  });
}
const token = (): string | undefined =>
  document.querySelector<HTMLInputElement>('input[name="token"]')?.value;

afterEach(cleanup);

describe("[P5-14] a fragment opened on an emailed link's page", () => {
  it.each([
    ["the skip link's", "#main", "main"],
    ["a percent-encoded name", "#caf%C3%A9", "café"],
    ["a name with a percent sign", "#100%", "100%"],
  ])("%s goes to that part of the page: the token and the address stay", (_, hash, part) => {
    open(link("A"), part);
    follow(hash);
    expect(token()).toBe("A".repeat(43));
    expect(window.location.hash).toBe(hash);
  });

  it.each(["#%E0%A4%A", "#nowhere", `#${ID}.short`])(
    "%s names no part and is no link: the message takes the form's place and the focus",
    (hash) => {
      open(link("A"));
      follow(hash);
      expect(token()).toBeUndefined();
      expect(screen.getByTestId("link-unusable")).toHaveFocus();
      expect(window.location.hash).toBe("");
    },
  );

  it.each(["", "#main"])(
    "a page opened with '%s' and no link shows the message and leaves the focus where it is",
    (hash) => {
      open(hash);
      expect(screen.getByText("This link does not work")).toBeInTheDocument();
      expect(document.body).toHaveFocus();
    },
  );

  it("the link is the one the event names, even when the address has moved on", () => {
    open(link("A"));
    follow(link("B"), "");
    expect(token()).toBe("B".repeat(43));
  });
});
