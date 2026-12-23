import { z } from "zod";

/** A map point as a form sends it: any place on Earth. The service checks the country and the distance (C-231). */
export const pointInput = z
  .object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) })
  .strict();
