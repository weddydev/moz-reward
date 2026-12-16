// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { keepFocus, LANDING } from "./keep-focus";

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
    <button id="other">Other</button></main>`;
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
