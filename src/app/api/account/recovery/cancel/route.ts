import { cancelRecoveryByLinkRoute } from "@/server/services/account-recovery-links";

export const dynamic = "force-dynamic";

/** P2-13: the old address cancels an approved account recovery (the link's token, as a form body). POST only. */
export const POST = cancelRecoveryByLinkRoute;
