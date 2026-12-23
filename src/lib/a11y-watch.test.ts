// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { keepFocus, LANDING, quietAnnouncer, watchScrolled } from "./a11y-watch";
import { focusNewPage } from "./focus-page";

let stop: () => void;
const el = (id: string): HTMLElement => document.getElementById(id)!;
const seen = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

beforeEach(() => {
  history.replaceState(null, "", "/shops/1");
  document.body.innerHTML = `
    <main id="main"><section id="card"><div id="slot"><button id="ask">Request points</button></div></section>
    <button id="other">Other</button></main><button id="other-dock">Dock</button>`;
  stop = keepFocus();
});
afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

it("[P5-09] the pressed control is replaced: focus lands on what is left around it, until it moves on", async () => {
  el("ask").focus();
  el("slot").innerHTML = "<p>Request sent</p>";
  await seen();
  expect(document.activeElement).toBe(el("slot"));
  expect(el("slot").hasAttribute(LANDING)).toBe(true);
  el("other").focus();
  expect(el("slot").hasAttribute("tabindex")).toBe(false);
  expect(el("slot").hasAttribute(LANDING)).toBe(false);
});

it("[P5-09] a control already in use when the watcher starts is kept too", async () => {
  stop();
  el("ask").focus();
  stop = keepFocus();
  el("slot").innerHTML = "<p>Request sent</p>";
  await seen();
  expect(document.activeElement).toBe(el("slot"));
});

it("[P5-09] nothing of it is left on the page: focus goes nowhere, not to the heading", async () => {
  document.body.insertAdjacentHTML("beforeend", `<h1>Offers</h1><button id="alone">Close</button>`);
  el("alone").focus();
  el("alone").remove();
  await seen();
  expect(document.activeElement).toBe(document.body);
});

it("[P5-09] an overlay its parent takes away: back to what opened it, also after a trip to a date picker", async () => {
  el("ask").focus();
  el("main").insertAdjacentHTML("beforeend", `<dialog open id="d"><input id="date"></dialog>`);
  el("date").focus();
  el("date").blur();
  await seen();
  el("date").focus();
  el("d").remove();
  await seen();
  expect(document.activeElement).toBe(el("ask"));
});

it("[P5-09] a step replaced inside an open overlay: what opened it is still what closes it", async () => {
  el("ask").focus();
  el("main").insertAdjacentHTML(
    "beforeend",
    `<dialog open id="d"><div id="body"><button id="send">Approve</button></div></dialog>`,
  );
  el("send").focus();
  // The answer takes the form's place and the focus in one go, then the list loses the request.
  el("send").remove();
  el("body").innerHTML = `<button id="done">Done</button>`;
  el("done").focus();
  await seen();
  el("ask").remove();
  await seen();
  el("d").remove();
  await seen();
  expect(document.activeElement).toBe(el("slot"));
});

it("[P5-09] its whole card goes too: the next thing out that is still there", async () => {
  el("ask").focus();
  el("card").remove();
  await seen();
  expect(document.activeElement).toBe(el("main"));
});

it("[P5-09] a component that placed focus itself is left alone", async () => {
  el("ask").focus();
  el("slot").innerHTML = '<p id="code" tabindex="-1">K7Q 42M</p>';
  el("code").focus();
  await seen();
  expect(document.activeElement).toBe(el("code"));
});

it("[P5-09] a control left on purpose and removed later takes nothing back", async () => {
  el("ask").focus();
  el("ask").blur();
  await seen();
  el("slot").innerHTML = "";
  await seen();
  expect(document.activeElement).toBe(document.body);
});

it("[P5-09] another page: its heading gets the focus, not a leftover of the old one", async () => {
  el("ask").focus();
  history.pushState(null, "", "/help");
  el("main").innerHTML = "<h1>Help</h1><a href='#q'>A question</a>";
  await seen();
  expect(document.activeElement).toBe(document.querySelector("h1"));
});

it("[P5-09] a page's name is said once: by the heading that takes the focus, else by Next.js's announcer", async () => {
  const host = document.createElement("next-route-announcer");
  const region = document.createElement("div");
  region.setAttribute("aria-live", "assertive");
  host.attachShadow({ mode: "open" }).append(region);
  document.body.append(host);
  const off = quietAnnouncer();
  const goTo = (path: string): void => {
    history.pushState(null, "", path);
    el("main").innerHTML = "<h1>Offers</h1>";
    focusNewPage(el("main"));
  };
  goTo("/offers");
  await seen();
  expect(region.getAttribute("aria-live")).toBe("off");
  el("other-dock").focus();
  goTo("/wallet");
  await seen();
  expect(region.getAttribute("aria-live")).toBe("assertive");
  off();
});

// Next.js's own component, not a copy: an upgrade that drops or renames its element, or closes its root, fails here.
it("[P5-14] Next.js still announces a new page from the element quietAnnouncer looks for", async () => {
  const { AppRouterAnnouncer } = await import("next/dist/client/components/app-router-announcer");
  render(createElement(AppRouterAnnouncer, { tree: ["", {}] }));
  const region = document
    .querySelector("next-route-announcer")
    ?.shadowRoot?.querySelector("[aria-live]");
  expect(region?.getAttribute("aria-live")).toBe("assertive");
  const off = quietAnnouncer();
  history.pushState(null, "", "/offers");
  el("main").innerHTML = "<h1>Offers</h1>";
  focusNewPage(el("main"));
  await seen();
  expect(region?.getAttribute("aria-live")).toBe("off");
  off();
});

it("[P5-09] an overlay's scrolled body is marked, and unmarked at the top", () => {
  const off = watchScrolled();
  el("main").innerHTML = `<div id="body" class="overlay-body"></div>`;
  for (const top of [40, 0]) {
    el("body").scrollTop = top;
    el("body").dispatchEvent(new Event("scroll"));
    expect(el("body").hasAttribute("data-scrolled")).toBe(top > 0);
  }
  off();
});
