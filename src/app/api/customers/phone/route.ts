import { revealPhoneRoute } from "@/server/services/customer-routes";

export const dynamic = "force-dynamic";

/** P2-03: reveal one member's phone number (owner, or staff the owner allowed); logged, `no-store`. POST only. */
export const POST = revealPhoneRoute;
