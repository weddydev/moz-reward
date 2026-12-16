import "@/features/admin/admin-shell.css";
import { BreakGlassBanner } from "@/features/admin/break-glass/BreakGlassBanner";
import { PasskeyStepUpProvider } from "@/features/auth/passkey-step-up";
import { PortalShell } from "@/features/portal/PortalShell";
import { navFor } from "@/features/portal/routes";
import { gatePortalLayout } from "@/server/portal/gate";
import { shellChrome } from "@/server/portal/shell";

/**
 * Admin portal layout (P0-12). The gate runs before anything renders: a deny is a redirect or the 403 page
 * with no shell or nav. Layouts don't re-render on navigation, so every page calls its own gate as well.
 */
export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const gate = await gatePortalLayout("admin");
  const chrome = await shellChrome("admin", gate);
  return (
    <PortalShell nav={navFor("admin", gate.role ?? null)} chrome={chrome}>
      {gate.principal?.breakGlass ? (
        <BreakGlassBanner sessionCreatedAt={gate.principal.sessionCreatedAt} />
      ) : null}
      {/* P5-07: the step-up dialogs offer "Use a passkey" only to an account that has one. */}
      <PasskeyStepUpProvider hasPasskey={gate.principal?.hasPasskey ?? false}>
        {children}
      </PasskeyStepUpProvider>
    </PortalShell>
  );
}
