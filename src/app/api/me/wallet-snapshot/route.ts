import { walletSnapshotResponse } from "@/server/services/wallet-snapshot-route";

export const dynamic = "force-dynamic";

/** P5-02: the signed-in customer's Wallet, cut to what the phone keeps for offline (PRODUCT §18). GET only. */
export async function GET(request: Request): Promise<Response> {
  return walletSnapshotResponse(request);
}
