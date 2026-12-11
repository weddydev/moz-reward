import { revealNumberRoute } from "@/server/services/listing-reveal-route";

export const dynamic = "force-dynamic";

/** P4-03: reveal a listing's contact number (signed-in 18+ customer, 20 a UK day). Never cached. */
export const POST = revealNumberRoute;
