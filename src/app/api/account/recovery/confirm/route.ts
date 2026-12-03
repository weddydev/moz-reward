import { confirmRecoveryByLinkRoute } from "@/server/services/account-recovery-links";

export const dynamic = "force-dynamic";

/** P2-13: an account recovery's new address confirms itself (the link's token, sent as a form body). POST only. */
export const POST = confirmRecoveryByLinkRoute;
