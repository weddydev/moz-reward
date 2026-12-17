/**
 * The parts of the Molten reference the parity harness compares (PD-01), shared by `/dev/molten`, the
 * reference-copy generator (`pnpm parity:reference`) and `tests/parity/*.spec.ts`.
 * - `anchor`: an exact substring of the element's opening tag in the frozen reference; the generator adds
 *   `data-parity="<name>"` to that element in the copy (never to the original).
 * - `status`: `pending` until the named PD task builds it on `/dev/molten` from production components; then
 *   `required`, and the static and frame parity specs compare it. A required part never goes back.
 */
export type ParityPart = {
  name: string;
  title: string;
  anchor: string;
  task: `PD-${string}`;
  status: "pending" | "required";
  /**
   * Compared on a plain white backdrop (its parent's background set to white on both pages): for a part whose
   * surroundings are built by a later task (the vault's orbit and ghost buttons were, PD-04 until PD-10), so only
   * the part itself is judged, never the stand-in around it.
   */
  isolate?: true;
  /**
   * Compared by its own spec, never by the generic static one: a part whose rest state comes after a pour run on
   * the page clock (the Gold Vault) or that exists only during a moment (the reward card, once the vault unlocks):
   * `tests/parity/vault.spec.ts` compares them at rest, mid-pour, full, unlocked and redeemed.
   */
  ownSpec?: true;
  /**
   * Compared at its own content height on both pages (`align-self: start`): for a grid tile whose row-mate is
   * built by a later task, which stretches the row (the Buttons tile until PD-05 built its Coin switch neighbour).
   */
  ownHeight?: true;
  /**
   * Compared over a blank white page (everything else hidden): for a fixed overlay whose see-through frames would
   * otherwise show each page's own content behind it (the toast while it fades in and out).
   */
  alone?: true;
  /**
   * Documented per-browser allowances above the harness limit (DECISIONS line required each): for a difference
   * that comes from the reference itself, not from the app (PD phase rule "Port, don't reinvent"). One allowance
   * or several (one per browser, H-94).
   */
  tolerance?: ParityAllowance | readonly ParityAllowance[];
};

/** The comparisons a parity allowance can be limited to: the static spec's, or the frame spec's. */
export type ParityCheck = "static" | "frames";

export type ParityAllowance = {
  browser: "chromium" | "webkit" | "all";
  max: number;
  why: string;
  /** Only in this check (H-94); unset = every check that compares the part, own specs included. */
  check?: ParityCheck;
};

function allowancesFor(part: ParityPart, browser: string, check?: ParityCheck): ParityAllowance[] {
  const t = part.tolerance;
  const list: readonly ParityAllowance[] = t === undefined ? [] : Array.isArray(t) ? t : [t];
  return list.filter(
    (a) =>
      (a.browser === "all" || a.browser === browser) &&
      (a.check === undefined || a.check === check),
  );
}

/**
 * The diff limit for `part` in `browser` and `check`: the harness limit, or the largest documented allowance
 * that applies (never below the harness limit).
 */
export function parityLimit(
  part: ParityPart,
  browser: string,
  harness: number,
  check?: ParityCheck,
): number {
  return allowancesFor(part, browser, check).reduce((max, a) => Math.max(max, a.max), harness);
}

/** The reasons of the allowances that apply, for a failing comparison's message ("" when none does). */
export function parityWhy(part: ParityPart, browser: string, check?: ParityCheck): string {
  return allowancesFor(part, browser, check)
    .map((a) => a.why)
    .join(" ");
}

export const PARITY_PARTS: readonly ParityPart[] = [
  {
    name: "intro",
    title: "Gilded Gate intro",
    anchor: 'id="intro"',
    task: "PD-09",
    status: "required",
  },
  {
    name: "language",
    title: "Design language",
    anchor: 'id="language"',
    task: "PD-02",
    status: "required",
  },
  {
    name: "molten-button",
    title: "Molten button",
    anchor: 'id="collectBtn"',
    task: "PD-04",
    status: "required",
  },
  {
    name: "orbit-button",
    title: "Orbit button",
    anchor: 'id="fillBtn"',
    task: "PD-04",
    status: "required",
  },
  {
    name: "ghost-button",
    title: "Ghost button",
    anchor: 'id="resetBtn"',
    task: "PD-04",
    status: "required",
  },
  {
    name: "heart-toggle",
    title: "Heart toggle",
    anchor: 'id="saveBtn"',
    task: "PD-04",
    status: "required",
    tolerance: {
      browser: "webkit",
      max: 0.03,
      why: "the reference's .ico-btn keeps WebKit's default button padding (2px top, 3px bottom), so its heart sits 0.5px higher in WebKit only (DECISIONS 22 Nov)",
    },
  },
  {
    name: "tile",
    title: "Buttons tile (placed tile surface, C-75)",
    anchor: '<article class="tile w7"',
    task: "PD-04",
    status: "required",
  },
  {
    name: "toast",
    title: "Toast",
    anchor: 'id="toasts"',
    task: "PD-04",
    status: "required",
    alone: true,
  },
  // Tiles that share an opening tag are found in this order: each hook added to the copy changes its tag, so the
  // next part with the same anchor finds the next tile (the Liquid choice tile, then the Gold seal tile; the
  // first box, then the second).
  {
    name: "coin-switch-tile",
    title: "Coin switch tile",
    anchor: '<article class="tile w5"',
    task: "PD-05",
    status: "required",
  },
  {
    name: "coin-switch",
    title: "Coin switch",
    anchor: 'aria-labelledby="lt1"',
    task: "PD-05",
    status: "required",
  },
  {
    name: "liquid-choice-tile",
    title: "Liquid choice tile",
    anchor: '<article class="tile w6"',
    task: "PD-05",
    status: "required",
  },
  {
    name: "liquid-choice",
    title: "Liquid choice",
    anchor: 'id="rewardPick"',
    task: "PD-05",
    status: "required",
    tolerance: {
      browser: "all",
      max: 0.0235,
      why: "the options' second line is ink-2, not the reference's ink-3 (DECISIONS 22 Nov \"PD-05 secondary text\"), and obsidian-2, not gold-deep, when chosen (C-319, DECISIONS 17 Dec): both below AA contrast at 11.5 px; measured 2.07% (Chromium) and 2.08% (WebKit) at 390, first frame 2.07%",
    },
  },
  {
    name: "seal-checkbox-tile",
    title: "Gold seal checkbox tile",
    anchor: '<article class="tile w6"',
    task: "PD-05",
    status: "required",
  },
  {
    name: "seal-checkbox",
    title: "Seal checkbox (unticking)",
    anchor: '<span class="box"',
    task: "PD-05",
    status: "required",
  },
  {
    name: "seal-checkbox-on",
    title: "Seal checkbox (ticking)",
    anchor: '<span class="box"',
    task: "PD-05",
    status: "required",
  },
  {
    name: "tabs-tile",
    title: "Tabs tile",
    anchor: '<article class="tile w4"',
    task: "PD-06",
    status: "required",
  },
  { name: "tabs", title: "Tabs", anchor: 'id="seg"', task: "PD-06", status: "required" },
  {
    name: "stars-tile",
    title: "Rate your visit tile",
    anchor: '<article class="tile w4"',
    task: "PD-06",
    status: "required",
  },
  { name: "stars", title: "Star rating", anchor: 'id="stars"', task: "PD-06", status: "required" },
  {
    name: "slider-tile",
    title: "Molten slider tile",
    anchor: '<article class="tile w4"',
    task: "PD-06",
    status: "required",
  },
  { name: "slider", title: "Slider", anchor: 'id="slider"', task: "PD-06", status: "required" },
  {
    name: "text-field-tile",
    title: "Input tile",
    anchor: '<article class="tile w5"',
    task: "PD-06",
    status: "required",
  },
  {
    name: "text-field",
    title: "Text field",
    anchor: 'id="field"',
    task: "PD-06",
    status: "required",
    tolerance: {
      browser: "all",
      max: 0.03,
      why: 'the resting label is ink-2, not the reference\'s ink-3, which is below AA at 16 px (DECISIONS 22 Nov "PD-05 secondary text"); measured 1.2-1.8% static, 2.6% at the first frame (390, both engines)',
    },
  },
  {
    name: "member-card-tile",
    title: "Member card tile",
    anchor: '<article class="tile w7"',
    task: "PD-06",
    status: "required",
  },
  {
    name: "member-card",
    title: "Member card",
    anchor: 'id="mcard"',
    task: "PD-06",
    status: "required",
  },
  {
    name: "dock",
    title: "Floating dock",
    anchor: 'id="dock"',
    task: "PD-07",
    status: "required",
    tolerance: {
      browser: "chromium",
      max: 0.025,
      why: 'Chromium rasterises the labels inside the dock\'s backdrop blur layer one device pixel apart on the two pages (same layout to 1/10,000 px; with the backdrop filter off the diff is 0; WebKit 0): 2.0% at 1440 and 390, labels only (DECISIONS 23 Nov "PD-07 dock parity tolerance")',
    },
  },
  {
    name: "wallet-stack",
    title: "Wallet stack",
    anchor: 'id="stack"',
    task: "PD-08",
    status: "required",
    tolerance: {
      browser: "webkit",
      max: 0.06,
      why: `WebKit downsamples the card photos as <img> (object-fit: cover, next/image) differently from the reference's CSS background (background-size: cover): 4.3% at 390 and 1440 on a laptop, 5.57-5.61% on CI's Linux WebKit (spec-repeat 48154223469, 10/10), red only inside the photos and photo logos; layout, text, bar and rings match, and Chromium is under 1% (DECISIONS 23 Nov "PD-08 wipe parity", 9 Dec "H-94")`,
    },
  },
  {
    name: "shop",
    title: "Shop page",
    anchor: 'id="vShop"',
    task: "PD-08",
    status: "required",
    tolerance: [
      {
        browser: "chromium",
        max: 0.015,
        why: `Linux Chromium sets the offer cards' detail line and bottom edge 1 px higher than the reference (same CSS; the Mac is under 1%) and draws the dock labels a device pixel apart (the dock's own allowance): 1.09% at 390 (DECISIONS 23 Nov "PD-08 wipe parity")`,
      },
      {
        browser: "webkit",
        max: 0.024,
        check: "frames",
        why: `CI's Linux WebKit, frame at 0 ms (still the wallet screen): 2.10-2.12% (spec-repeat 48154229510, 5/5) = the wallet stack's photo resampling 1.89% + the documented AA colours (greeting --ink-2, bell count obsidian) 0.18% + the dock's Scan icon 0.03%; the static shop check keeps 1% (DECISIONS 9 Dec "H-94")`,
      },
    ],
  },
  {
    name: "vault",
    title: "Gold Vault",
    anchor: 'id="vault"',
    task: "PD-10",
    status: "required",
    ownSpec: true,
  },
  {
    name: "reward",
    title: "Reward unlocked",
    anchor: 'id="reward"',
    task: "PD-10",
    status: "required",
    ownSpec: true,
  },
];

/** Adds `data-parity` to each part's element in the reference HTML; throws if an anchor is missing or ambiguous
 *  (the first match must be the element; a second match elsewhere is allowed only for class anchors). */
export function addParityHooks(html: string, parts: readonly ParityPart[] = PARITY_PARTS): string {
  let out = html;
  for (const part of parts) {
    const at = out.indexOf(part.anchor);
    if (at < 0) throw new Error(`parity anchor not found: ${part.name} (${part.anchor})`);
    const open = part.anchor.startsWith("<") ? at : out.lastIndexOf("<", at);
    const nameEnd = out.slice(open + 1).search(/[\s>]/) + open + 1;
    if (out.slice(open, at).includes(">"))
      throw new Error(`parity anchor is not in an opening tag: ${part.name}`);
    out = `${out.slice(0, nameEnd)} data-parity="${part.name}"${out.slice(nameEnd)}`;
  }
  return out;
}

/**
 * Defects of the frozen reference that the copy corrects, so parity judges the design it intends (each one a
 * DECISIONS line; the original is never touched). Each `from` must appear exactly once.
 * - The phone's back button rule `.back{position:absolute;top:50px;left:14px;width:40px;height:40px;
 *   border-radius:50%;…}` also matches the member card's `.mface.back`, so in the reference the card's back face
 *   is a 40 px blurred circle and a flip shows an empty card (DECISIONS 23 Nov "Member card back face"). Scoped
 *   to the phone's button, the back face is the whole card with the QR code, as the tile's copy says.
 * - The wallet cards' gold bars (`.wc-bar i{width:var(--p)}`, `--p:72%`) all draw full width: `@property --p`
 *   (syntax `<number>`, for the redeem countdown ring) makes a percentage invalid. The copy gives each bar its
 *   width, so the stack shows the progress its labels state (720 / 1,000).
 */
export const REFERENCE_FIXES: readonly { why: string; from: string; to: string }[] = [
  ...(["60", "70", "72"] as const).map((p) => ({
    why: `the wallet card's bar width is --p, which the reference registers as a <number> (@property --p, for the redeem ring), so its --p:${p}% is invalid and every bar draws full (DECISIONS 23 Nov "PD-08 wipe parity")`,
    from: `<i style="--p:${p}%">`,
    to: `<i style="--p:${p}%;width:${p}%">`,
  })),
  {
    why: "the phone's .back button rule leaks onto the member card's back face",
    from: ".back{position:absolute;top:50px;left:14px;",
    to: ".back:not(.mface){position:absolute;top:50px;left:14px;",
  },
  {
    why: "an engine that draws the card flat (headless WebKit: no 3D) paints the back face over the front, mirrored; the face turned away is hidden as the app does (molten.css .m-mface), swapping where the turn passes 90°",
    from: ".mface.back{transform:rotateY(180deg);",
    to: '.mface{transition:visibility .7s linear(0,0 9.6%,1 9.6%,1)}.mcard[aria-label^="Member card."] .mface.back,.mcard[aria-label^="Member card showing"] .mface.front{visibility:hidden}.mface.back{transform:rotateY(180deg);',
  },
];

/** Applies `REFERENCE_FIXES`; throws if a fix no longer matches exactly once (the reference changed). */
export function withReferenceFixes(html: string): string {
  let out = html;
  for (const fix of REFERENCE_FIXES) {
    const hits = out.split(fix.from).length - 1;
    if (hits !== 1)
      throw new Error(
        `reference fix matched ${String(hits)} times (${fix.why}): update REFERENCE_FIXES`,
      );
    out = out.replace(fix.from, fix.to);
  }
  return out;
}

/**
 * Harness instrumentation, not a design change (C-92): the reference keeps its particle engine private inside
 * its script's IIFE, so the copy also hands that same object to `window.__refFx`. The FX parity spec wraps
 * `__refFx.burst` to record every burst the reference throws (the app records its own, `fxBursts`).
 */
export const FX_PROBE = {
  from: "  return { burst };\n",
  to: "  return (window.__refFx = { burst });\n",
};

export function withFxProbe(html: string): string {
  const hits = html.split(FX_PROBE.from).length - 1;
  if (hits !== 1)
    throw new Error(`FX probe matched ${String(hits)} times: the reference's fx engine changed`);
  return html.replace(FX_PROBE.from, FX_PROBE.to);
}

/** The reference's Google Fonts links, replaced in the copy by the app's own `@font-face` rules (`fonts.css`). */
export function withAppFonts(html: string): string {
  const links =
    /<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com">\s*<link rel="preconnect" href="https:\/\/fonts\.gstatic\.com" crossorigin>\s*<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^"]*">/;
  if (!links.test(html))
    throw new Error("the reference's Google Fonts links changed: update withAppFonts");
  return html.replace(links, '<link rel="stylesheet" href="fonts.css">');
}
