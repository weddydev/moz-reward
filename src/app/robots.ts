import { robotsRules } from "@/lib/seo/robots";
import { env } from "@/server/env";
import type { MetadataRoute } from "next";

// Per request: one image serves staging and production, so APP_ENV must be read at run time, not at build.
export const dynamic = "force-dynamic";

/** `/robots.txt` (P5-08): production lets crawlers see the public pages only; every other environment says `Disallow: /`. */
export default function robots(): MetadataRoute.Robots {
  const e = env();
  return robotsRules(e.APP_ENV, e.APP_URL);
}
