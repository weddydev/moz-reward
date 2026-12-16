import { z } from "zod";
import { normaliseBannerText } from "./banner-charset";
import {
  BANNER_ALIGNS,
  BANNER_LIMITS,
  BANNER_STYLES,
  bannerRawMax,
  bannerTextIssues,
  type BannerSpec,
  COLOUR_NOT_IN_TEMPLATE,
  COLOUR_RAW_MAX,
} from "./banner-spec-base";
import { BANNER_TEMPLATE_IDS, bannerTemplate } from "./banner-templates";

export * from "./banner-spec-base";

/**
 * What the banner builder sends to be rendered (P3-04 step C, plan §4): a template, the overlay text and its
 * style. The text is normalised (NFC, one space between words) and limited to the characters the bundled fonts
 * draw; the colour must be one of the template's own (each checked at ≥ 4.5:1 on its zone). The server's check:
 * `renderBannerAction` and the `images:offer-banner` job's payload. Server-side: the browser's builder uses the
 * zod-free `parseBannerSpec` (`./banner-spec-base`, same verdicts, P5-08 step D).
 */
const bannerText = (max: number, required: boolean) =>
  z
    .string()
    .max(bannerRawMax(max))
    .transform(normaliseBannerText)
    .superRefine((s, ctx) => {
      for (const message of bannerTextIssues(s, max, required))
        ctx.addIssue({ code: "custom", message });
    });

export const BANNER_SPEC: z.ZodType<BannerSpec> = z
  .object({
    template: z.enum(BANNER_TEMPLATE_IDS),
    headline: bannerText(BANNER_LIMITS.headline, true),
    subtext: bannerText(BANNER_LIMITS.subtext, false),
    style: z.enum(BANNER_STYLES),
    align: z.enum(BANNER_ALIGNS),
    colour: z.string().max(COLOUR_RAW_MAX),
  })
  .strict()
  .refine((s) => bannerTemplate(s.template).colours.some((c) => c.id === s.colour), {
    message: COLOUR_NOT_IN_TEMPLATE,
    path: ["colour"],
  });
