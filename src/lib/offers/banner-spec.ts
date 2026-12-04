import { z } from "zod";
import { normaliseBannerText, unsupportedChars, unsupportedMessage } from "./banner-charset";
import { BANNER_TEMPLATE_IDS, bannerTemplate, type BannerAlign } from "./banner-templates";
import { codePoints } from "./rules";
import type { BannerStyle } from "./banner-layout";

/**
 * What the banner builder sends to be rendered (P3-04 step C, plan §4): a template, the overlay text and its
 * style. The text is normalised (NFC, one space between words) and limited to the characters the bundled fonts
 * draw; the colour must be one of the template's own (each checked at ≥ 4.5:1 on its zone). Shared by the form,
 * `renderBannerAction` and the `images:offer-banner` job's payload. Client-safe.
 */

export const BANNER_LIMITS = { headline: 60, subtext: 300 } as const;
export const BANNER_STYLES = ["display", "headline"] as const satisfies readonly BannerStyle[];
export const BANNER_ALIGNS = ["left", "center", "right"] as const satisfies readonly BannerAlign[];

const bannerText = (max: number, required: boolean) =>
  z
    .string()
    .max(max * 4)
    .transform(normaliseBannerText)
    .superRefine((s, ctx) => {
      if (required && s.length === 0) ctx.addIssue({ code: "custom", message: "Add a headline." });
      if (codePoints(s) > max)
        ctx.addIssue({ code: "custom", message: `Use ${String(max)} characters or fewer.` });
      const bad = unsupportedChars(s);
      if (bad.length > 0) ctx.addIssue({ code: "custom", message: unsupportedMessage(bad) });
    });

export const COLOUR_NOT_IN_TEMPLATE = "Choose one of this template's colours." as const;

export const BANNER_SPEC = z
  .object({
    template: z.enum(BANNER_TEMPLATE_IDS),
    headline: bannerText(BANNER_LIMITS.headline, true),
    subtext: bannerText(BANNER_LIMITS.subtext, false),
    style: z.enum(BANNER_STYLES),
    align: z.enum(BANNER_ALIGNS),
    colour: z.string().max(40),
  })
  .strict()
  .refine((s) => bannerTemplate(s.template).colours.some((c) => c.id === s.colour), {
    message: COLOUR_NOT_IN_TEMPLATE,
    path: ["colour"],
  });
export type BannerSpec = z.output<typeof BANNER_SPEC>;
