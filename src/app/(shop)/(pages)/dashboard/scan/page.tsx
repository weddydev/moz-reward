import { HappyHourBadge } from "@/features/happy-hour/HappyHourBadge";
import { MemberScanner } from "@/features/scan/MemberScanner";
import { versionActiveAt } from "@/lib/loyalty/programme";
import { gateShopRoute } from "@/server/portal/gate";
import { readApproveLimits } from "@/server/repos/approvals";
import { listProgrammeVersions } from "@/server/repos/loyalty";
import { readQuickPicks } from "@/server/repos/point-requests";
import { readShopCountry } from "@/server/repos/shop-settings";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Scan" };

/**
 * The member scanner (P2-02, PRODUCT §5 "Member QR scan", §18; DESIGN §15 screen 18): owner and staff. The browser
 * asks for the camera when the page opens (`Permissions-Policy: camera=(self)`, SECURITY §5). The page reads what the award
 * panel's live gold preview needs (programme versions, quick-picks, the caller's limit and the platform cap);
 * the server prices and guards every award again.
 */
export default async function ShopScanPage(): Promise<React.JSX.Element> {
  const { shopId, scope, role } = await gateShopRoute("/dashboard/scan");
  const now = new Date();
  const [versions, quickPicks, limits, country] = await Promise.all([
    listProgrammeVersions(scope),
    readQuickPicks(scope),
    readApproveLimits(scope),
    readShopCountry(scope),
  ]);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-h1">Scan</h1>
          {/* P3-09: staff see when gold is multiplied (a request counts at the time it was sent). */}
          <HappyHourBadge
            happyHours={versionActiveAt(versions, now)?.happyHours ?? null}
            serverNow={now.toISOString()}
            withMultiplier
          />
        </div>
        <p className="text-body text-ink-2">
          Scan a member&apos;s QR code, or type their member ID, to award gold.
        </p>
      </div>
      <MemberScanner
        shopId={shopId}
        role={role}
        country={country}
        preview={{ versions, quickPicks, cap: limits.cap, limit: limits.limit }}
      />
    </div>
  );
}
